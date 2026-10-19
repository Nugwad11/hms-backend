/**
 * Directory — service.
 *
 * Seven read endpoints, all tenant-scoped and all inside a read transaction
 * (`SET LOCAL app.current_facility` + `readOnly`) so RLS sees the right tenant.
 * None is paginated: they are bounded reference lists (or a count summary), and
 * the pagination envelope would be ceremony — recorded in BUILD_STATUS.md.
 *
 * "Today" has exactly one definition: the start of the facility's calendar day
 * in `DEFAULT_TIMEZONE`, per `GET /meta/today`. `bookedToday` and the drug-batch
 * expiry floor both use it, so a midnight report and a dispensing screen can
 * never disagree about what "today" meant.
 */
import { env } from "../../config/env.js";
import { addDays, startOfDayInZone, toDateKey } from "../../shared/datetime.js";
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import {
  findActiveDepartments,
  findAppointmentDepartments,
  findBeds,
  findBookingsToday,
  findClinics,
  findDrugBatches,
  findMedicalHistory,
  findReferralCompanies,
  findResources,
} from "./repository.js";
import type {
  BedOccupancyWire,
  ClinicWire,
  DrugBatchWire,
  MedicalHistoryEntryWire,
  MedicalHistoryQuery,
  ReferralCompanyWire,
  ResourceWire,
} from "./schemas.js";

/** The facility's business "today" as UTC instants, `[start, start + 1d)`. */
function todayBounds(): { from: Date; to: Date } {
  const from = startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE);
  return { from, to: addDays(from, 1) };
}

/**
 * `GET /api/v1/clinics` — the clinic list. Departments are not a stored list:
 * they are the distinct `department` values among the clinic's live bookings,
 * which is the same data the mock hardcodes per clinic.
 */
export function listClinics(): Promise<ClinicWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const [clinics, appointments, depts] = await Promise.all([
        findClinics(tx, facilityId),
        findAppointmentDepartments(tx, facilityId),
        findActiveDepartments(tx, facilityId),
      ]);
      const departmentsByClinic = new Map<string, string[]>();
      for (const row of appointments) {
        if (row.clinicId === null || row.department === null) continue;
        const departments = departmentsByClinic.get(row.clinicId) ?? [];
        if (!departments.includes(row.department)) departments.push(row.department);
        departmentsByClinic.set(row.clinicId, departments);
      }
      const allDeptNames = depts.map((d) => d.name);
      return clinics.map((clinic) => {
        let clinicDepts = (departmentsByClinic.get(clinic.id) ?? []).sort();
        if (clinicDepts.length === 0) {
          clinicDepts = allDeptNames;
        }
        return {
          name: clinic.name,
          departments: clinicDepts,
        };
      });
    },
    { facilityId },
  );
}

/** `GET /api/v1/departments` — active departments available for scheduling. */
export function listDepartments(): Promise<Array<{ id: string; name: string }>> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findActiveDepartments(tx, facilityId);
      return rows.map(({ id, name }) => ({ id, name }));
    },
    { facilityId },
  );
}

/** `GET /api/v1/resources` — locations and devices with their bookings today. */
export function listResources(): Promise<ResourceWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const { from, to } = todayBounds();
      const [resources, bookings] = await Promise.all([
        findResources(tx, facilityId),
        findBookingsToday(tx, facilityId, from, to),
      ]);
      const booked = new Map<string, number>();
      for (const row of bookings) {
        if (row.roomResourceId === null) continue;
        booked.set(row.roomResourceId, (booked.get(row.roomResourceId) ?? 0) + 1);
      }
      return resources.map((resource) => ({
        id: resource.id,
        name: resource.name,
        kind: resource.kind as ResourceWire["kind"],
        bookedToday: booked.get(resource.id) ?? 0,
      }));
    },
    { facilityId },
  );
}

/**
 * `GET /api/v1/medical-history?patient=…` — one patient's conditions, onset
 * first (`since` is a date string, so ascending is chronological).
 */
export function listMedicalHistory(query: MedicalHistoryQuery): Promise<MedicalHistoryEntryWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findMedicalHistory(tx, facilityId, query.patient);
      return rows.map((row) => ({
        id: row.id,
        patientEmrId: row.patient.emrId,
        condition: row.condition,
        since: row.since,
        status: row.status as MedicalHistoryEntryWire["status"],
        ...(row.notes === null ? {} : { notes: row.notes }),
        recordedAt: row.recordedAt.toISOString(),
      }));
    },
    { facilityId },
  );
}

/** `GET /api/v1/referral-companies` — the active referral/insurance partners. */
export function listReferralCompanies(): Promise<ReferralCompanyWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findReferralCompanies(tx, facilityId);
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        contactPerson: row.contactPerson,
        phone: row.phone,
        email: row.email,
        // Optional in the contract: omit, do not send null.
        ...(row.address === null ? {} : { address: row.address }),
      }));
    },
    { facilityId },
  );
}

/**
 * `GET /api/v1/drugs/batches` — dispenseable stock, FEFO. The mocked rule
 * "only batches with valid expiry and stock above zero are listed" is enforced
 * here; `forceAvailable` never forces (no schema column, see `schemas.ts`).
 */
export function listDrugBatches(): Promise<DrugBatchWire[]> {
  const facilityId = requireFacilityId();
  const { from } = todayBounds();
  return withReadTransaction(
    async (tx) => {
      const rows = await findDrugBatches(tx, facilityId, from);
      return rows.map((row) => ({
        id: row.id,
        brand: row.drug.brand,
        batchNo: row.batchNo,
        expiry: toDateKey(row.expiryDate),
        stock: row.stock,
        unit: row.drug.unit,
        forceAvailable: false,
      }));
    },
    { facilityId },
  );
}

/**
 * `GET /api/v1/beds/occupancy` — the bed board summary. `percentOccupied` is
 * rounded like the mock, and an empty facility reads 0, never a division error.
 */
export function bedOccupancy(): Promise<BedOccupancyWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const beds = await findBeds(tx, facilityId);
      const counts = { occupied: 0, available: 0, cleaning: 0, reserved: 0 };
      for (const bed of beds) {
        if (bed.status === "Occupied") counts.occupied += 1;
        else if (bed.status === "Available") counts.available += 1;
        else if (bed.status === "Cleaning") counts.cleaning += 1;
        // A status the board does not recognise counts as reserved rather than
        // silently dropping the bed from the summary.
        else counts.reserved += 1;
      }
      const total = beds.length;
      return {
        total,
        occupied: counts.occupied,
        available: counts.available,
        cleaning: counts.cleaning,
        reserved: counts.reserved,
        percentOccupied: total === 0 ? 0 : Math.round((counts.occupied / total) * 100),
      };
    },
    { facilityId },
  );
}