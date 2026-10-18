/**
 * Inpatient — service.
 *
 * §1.2's three read surfaces, all plain `{ data }` lists (a bed board and an
 * admission queue are rendered whole; paging them would be ceremony over a
 * bounded ward's worth of rows):
 *
 *   GET /wards      → every active ward with its ordered, active beds
 *   GET /beds       → those same beds flattened (the mock's `allBeds()`), or
 *                     the single bed a `?patient=` occupies (`bedFor()`)
 *   GET /admissions → the admission queue newest-first, `?patient=` / `?inbound=`
 *
 * ## Bed state: the admission is the source of truth
 *
 * `beds.status` is a denormalised cache (the migration says so). The occupant
 * here is resolved from **open bedded admissions** — `admittedAt` set,
 * `bedId` set, not discharged — because that is the row that knows *who* is in
 * the bed and *when the charge started* (Inpatient Care p4: the daily bed
 * charge begins at assignment, `bedChargeStartsAt ?? admittedAt`). The wire
 * keeps the stored `status` as given: reconciling a stale cache is a write-path
 * concern, and this surface does not write.
 *
 * ## Derived, never stored
 *
 * `admitted` = `admittedAt` set; `inbound` = admitted with no bed yet — the
 * exact predicate the `idx_admissions_inbound` migration indexes. Deriving both
 * here means the API and the index can never disagree.
 */
import type { Prisma } from "@prisma/client";
import { ID_SERIES, PERMISSIONS } from "../../config/constants.js";
import type { Tx } from "../../platform/db/prisma.js";
import { requireActor, requireFacilityId } from "../../platform/db/request-context.js";
import { nextBusinessId, withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { ConflictError, NotFoundError, UnprocessableError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import {
  claimAdmissionBed,
  countBedsInWard,
  createAdmissionRow,
  createBed as repoCreateBed,
  createWard as repoCreateWard,
  deleteBed as repoDeleteBed,
  deleteWard as repoDeleteWard,
  dischargeAdmission as repoDischargeAdmission,
  findActiveAdmissionForBed,
  findAdmissionBed,
  findAdmissionByIdOrBusinessId,
  findAdmissions,
  findAllWards,
  findBedById,
  findBedByLabel,
  findBedsByWard,
  findConsultants,
  findOpenBedAdmission,
  findOpenPatientAdmission,
  findPatientForAdmission,
  findWardByCode,
  findWardById,
  findWardByName,
  findWards,
  updateBed as repoUpdateBed,
  updateWard as repoUpdateWard,
  type AdmissionRow,
  type BedRow,
  type ConsultantRow,
} from "./repository.js";
import type {
  AdmissionWire,
  AdmissionsQuery,
  BedStatusWire,
  BedsQuery,
  BedWire,
  CreateAdmissionInput,
  CreateBedInput,
  CreateWardInput,
  DetailedBedWire,
  DetailedWardWire,
  DischargeAdmissionInput,
  DischargeWire,
  UpdateBedInput,
  UpdateWardInput,
  WardDetailWire,
  WardWire,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * An occupant: admitted, bedded, not discharged. Mirrors the open-occupancy
 * reading of `idx_admissions_inbound` plus `dischargedAt IS NULL`, so a
 * discharged row whose `bedId` was never cleared cannot hold a bed.
 */
const OPEN_BEDDED: Prisma.AdmissionWhereInput = {
  admittedAt: { not: null },
  bedId: { not: null },
  dischargedAt: null,
};

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union at
 * the boundary has already proven the value is one of the two; the EMR pattern
 * decides which predicate builds, and the EMR branch requires a live patient —
 * a deleted patient's record must not be discoverable.
 */
function patientScope(patient: string | undefined): Prisma.AdmissionWhereInput {
  if (patient === undefined) return {};
  return PATIENT_EMR_ID.test(patient)
    ? { patient: { emrId: patient, deletedAt: null } }
    : { patientId: patient };
}

/**
 * The `?inbound=` filter — the same predicate the wire derives, so a caller can
 * ask for the queue the API would have labelled `inbound: true` itself.
 * `undefined` (absent) adds nothing; `false` is the set complement, not "all".
 */
function inboundScope(inbound: boolean | undefined): Prisma.AdmissionWhereInput {
  if (inbound === undefined) return {};
  return inbound
    ? { admittedAt: { not: null }, bedId: null }
    : { OR: [{ admittedAt: null }, { bedId: { not: null } }] };
}

/** Bed occupants keyed by `bedId` — one read per request, never one per bed. */
async function loadOccupants(
  tx: Tx,
  facilityId: string,
  patient: string | undefined,
): Promise<Map<string, AdmissionRow>> {
  const rows = await findAdmissions(tx, {
    facilityId,
    ...OPEN_BEDDED,
    ...patientScope(patient),
  });
  const byBed = new Map<string, AdmissionRow>();
  for (const row of rows) {
    if (row.bedId !== null) byBed.set(row.bedId, row);
  }
  return byBed;
}

/**
 * Mock clinician strings ("Dr. A. Okonkwo") are display names; the real source
 * is the `users` row, composed from its parts as appointments and encounters do.
 */
function toName(row: ConsultantRow): string {
  return [row.title, row.firstName, row.lastName].filter(Boolean).join(" ");
}

/**
 * One batched `IN` lookup for every consultant referenced by these rows,
 * returning `id → display name`. Ids are de-duplicated; a `consultantId` that
 * no longer resolves (dangling, or a user since removed) simply has no entry
 * and is omitted from the wire rather than sent as a bare id.
 */
async function consultantIndex(tx: Tx, rows: AdmissionRow[]): Promise<Map<string, string>> {
  const ids = [
    ...new Set(rows.map((row) => row.consultantId).filter((id): id is string => id !== null)),
  ];
  const consultants = await findConsultants(tx, ids);
  return new Map(consultants.map((row) => [row.id, toName(row)]));
}

function displayName(consultants: Map<string, string>, consultantId: string | null): string | undefined {
  if (consultantId === null) return undefined;
  return consultants.get(consultantId);
}

function toBedWire(
  wardName: string,
  bed: BedRow,
  occupant: AdmissionRow | undefined,
  consultants: Map<string, string>,
): BedWire {
  const since = occupant === undefined ? null : (occupant.bedChargeStartsAt ?? occupant.admittedAt);
  const consultant =
    occupant === undefined ? undefined : displayName(consultants, occupant.consultantId);
  return {
    id: bed.id,
    ward: wardName,
    label: bed.label,
    status: bed.status as BedStatusWire,
    ...(occupant === undefined ? {} : { patientEmrId: occupant.patient.emrId }),
    ...(since === null ? {} : { admittedAt: since.toISOString() }),
    ...(consultant === undefined ? {} : { consultant }),
  };
}

function toAdmissionWire(row: AdmissionRow, consultants: Map<string, string>): AdmissionWire {
  const consultant = displayName(consultants, row.consultantId);
  return {
    id: row.admissionId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    requestedAt: row.requestedAt.toISOString(),
    admitted: row.admittedAt !== null,
    inbound: row.admittedAt !== null && row.bedId === null,
    ...(row.bedId === null ? {} : { bedId: row.bedId }),
    ...(consultant === undefined ? {} : { consultant }),
    ...(row.dischargeType === null ? {} : { discharge: row.dischargeType as DischargeWire }),
    ...(row.dischargedAt === null ? {} : { dischargedAt: row.dischargedAt.toISOString() }),
  };
}

/** `GET /api/v1/wards` — active wards in board order, beds nested. */
export function listWards(): Promise<WardWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const wards = await findWards(tx, { facilityId, active: true });
      const occupants = await loadOccupants(tx, facilityId, undefined);
      const consultants = await consultantIndex(tx, [...occupants.values()]);
      return wards.map((ward) => ({
        name: ward.name,
        beds: ward.beds.map((bed) => toBedWire(ward.name, bed, occupants.get(bed.id), consultants)),
      }));
    },
    { facilityId },
  );
}

/** `GET /api/v1/beds` — every active bed, or the one bed `?patient=` holds. */
export function listBeds(query: BedsQuery): Promise<BedWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const wards = await findWards(tx, { facilityId, active: true });
      // Scoped by patient when asked, so an unoccupied/undischarged-from bed
      // cannot be attributed to the caller's patient.
      const occupants = await loadOccupants(tx, facilityId, query.patient);
      const consultants = await consultantIndex(tx, [...occupants.values()]);
      const beds = wards.flatMap((ward) => ward.beds.map((bed) => ({ ward: ward.name, bed })));
      // `bedFor(patient)` answers "the bed that patient occupies", so a patient
      // filter narrows to occupied-by-them; without it, every active bed shows.
      const visible =
        query.patient === undefined ? beds : beds.filter(({ bed }) => occupants.has(bed.id));
      return visible.map(({ ward, bed }) =>
        toBedWire(ward, bed, occupants.get(bed.id), consultants),
      );
    },
    { facilityId },
  );
}

/** `GET /api/v1/admissions` — newest-first queue, `?patient=` / `?inbound=`. */
export function listAdmissions(query: AdmissionsQuery): Promise<AdmissionWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findAdmissions(tx, {
        facilityId,
        ...patientScope(query.patient),
        ...inboundScope(query.inbound),
      });
      const consultants = await consultantIndex(tx, rows);
      return rows.map((row) => toAdmissionWire(row, consultants));
    },
    { facilityId },
  );
}

/** `POST /api/v1/admissions` — atomically claim a bed and admit a patient. */
export function createAdmission(input: CreateAdmissionInput): Promise<AdmissionWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_ADMIT);
  const facilityId = requireFacilityId();

  return withTenantTransaction(async (tx) => {
    const patient = await findPatientForAdmission(tx, facilityId, input.patientEmrId);
    if (patient === null) throw new NotFoundError("Patient", input.patientEmrId);

    const openAdmission = await findOpenPatientAdmission(tx, facilityId, patient.id);
    if (openAdmission !== null) {
      throw new ConflictError("This patient already has an active admission.");
    }

    const bed = await findAdmissionBed(tx, facilityId, input.bedId);
    if (bed === null || !bed.active || !bed.ward.active) {
      throw new UnprocessableError("The selected bed is not available for admission.");
    }
    if (await findOpenBedAdmission(tx, facilityId, bed.id)) {
      throw new ConflictError("The selected bed already has an active admission.");
    }
    const now = new Date();
    const reservationIsActive =
      bed.reservedForPatientId !== null &&
      (bed.reservedUntil === null || bed.reservedUntil.getTime() > now.getTime());
    const reservedForAnotherPatient =
      reservationIsActive && bed.reservedForPatientId !== patient.id;
    if (bed.status !== "Available" || reservedForAnotherPatient) {
      throw new ConflictError("The selected bed is no longer available.");
    }

    const claimed = await claimAdmissionBed(tx, facilityId, bed.id);
    if (!claimed) throw new ConflictError("The selected bed is no longer available.");

    const sequence = await nextBusinessId(tx, ID_SERIES.ADMISSION.key, ID_SERIES.ADMISSION.period, now);
    const admissionId = formatBusinessId(ID_SERIES.ADMISSION, now, sequence);
    const row = await createAdmissionRow(tx, {
      id: newId(),
      facilityId,
      admissionId,
      patientId: patient.id,
      wardId: bed.wardId,
      bedId: bed.id,
      consultantId: bed.ward.consultantId,
      referringDoctorName: input.referringDoctorName ?? null,
      diagnosis: input.diagnosis ?? null,
      requestedAt: now,
      admittedAt: now,
      bedChargeStartsAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await writeAudit(tx, {
      action: "inpatient.admitted",
      entityType: "admission",
      entityId: row.id,
      businessId: admissionId,
      after: { patientId: patient.id, wardId: bed.wardId, bedId: bed.id },
    });

    const consultants = await consultantIndex(tx, [row]);
    return toAdmissionWire(row, consultants);
  }, {
    facilityId,
    isolationLevel: "Serializable",
  });
}

/* ---------------------------------------------------- ward management */

export async function listDetailedWards(): Promise<DetailedWardWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const wards = await findAllWards(tx, facilityId);
      const occupants = await loadOccupants(tx, facilityId, undefined);
      const consultants = await consultantIndex(tx, [...occupants.values()]);

      return wards.map((ward) => {
        const beds = ward.beds;
        const bedCount = beds.length;
        let occupiedCount = 0;
        let availableCount = 0;
        let cleaningCount = 0;
        let reservedCount = 0;

        for (const bed of beds) {
          if (occupants.has(bed.id) || bed.status === "Occupied") {
            occupiedCount++;
          } else if (bed.status === "Available") {
            availableCount++;
          } else if (bed.status === "Cleaning") {
            cleaningCount++;
          } else if (bed.status === "Reserved") {
            reservedCount++;
          }
        }

        const consultantName = ward.consultantId ? consultants.get(ward.consultantId) ?? null : null;

        return {
          id: ward.id,
          name: ward.name,
          code: ward.code,
          clinicId: ward.clinicId,
          departmentId: ward.clinicId,
          departmentName: ward.clinic?.name ?? null,
          consultantId: ward.consultantId,
          consultantName,
          dailyCharge: Number(ward.dailyCharge),
          active: ward.active,
          sortOrder: ward.sortOrder,
          bedCount,
          occupiedCount,
          availableCount,
          cleaningCount,
          reservedCount,
          createdAt: ward.createdAt.toISOString(),
          updatedAt: ward.updatedAt.toISOString(),
        };
      });
    },
    { facilityId },
  );
}

export async function getWardDetails(id: string): Promise<WardDetailWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const ward = await findWardById(tx, facilityId, id);
      if (ward === null) throw new NotFoundError("Ward", id);

      const occupants = await loadOccupants(tx, facilityId, undefined);
      const consultants = await consultantIndex(tx, [...occupants.values()]);

      let occupiedCount = 0;
      let availableCount = 0;
      let cleaningCount = 0;
      let reservedCount = 0;

      const detailedBeds: DetailedBedWire[] = ward.beds.map((bed) => {
        const occupant = occupants.get(bed.id);
        const since = occupant === undefined ? null : (occupant.bedChargeStartsAt ?? occupant.admittedAt);
        const consultant = occupant === undefined ? undefined : displayName(consultants, occupant.consultantId);

        const isOccupied = occupant !== undefined || bed.status === "Occupied";
        if (isOccupied) occupiedCount++;
        else if (bed.status === "Available") availableCount++;
        else if (bed.status === "Cleaning") cleaningCount++;
        else if (bed.status === "Reserved") reservedCount++;

        return {
          id: bed.id,
          wardId: ward.id,
          wardName: ward.name,
          wardCode: ward.code,
          label: bed.label,
          status: (isOccupied ? "Occupied" : bed.status) as BedStatusWire,
          dailyCharge: Number(Number(bed.dailyCharge) > 0 ? bed.dailyCharge : ward.dailyCharge),
          notes: bed.notes,
          active: bed.active,
          sortOrder: bed.sortOrder,
          ...(occupant === undefined
            ? {}
            : {
                patientEmrId: occupant.patient.emrId,
                patientName: `${occupant.patient.firstName} ${occupant.patient.lastName}`,
                admissionId: occupant.admissionId,
              }),
          ...(since === null ? {} : { admittedAt: since.toISOString() }),
          ...(consultant === undefined ? {} : { consultant }),
          createdAt: bed.createdAt.toISOString(),
          updatedAt: bed.updatedAt.toISOString(),
        };
      });

      return {
        id: ward.id,
        name: ward.name,
        code: ward.code,
        clinicId: ward.clinicId,
        departmentId: ward.clinicId,
        departmentName: ward.clinic?.name ?? null,
        consultantId: ward.consultantId,
        consultantName: ward.consultantId ? consultants.get(ward.consultantId) ?? null : null,
        dailyCharge: Number(ward.dailyCharge),
        active: ward.active,
        sortOrder: ward.sortOrder,
        bedCount: ward.beds.length,
        occupiedCount,
        availableCount,
        cleaningCount,
        reservedCount,
        createdAt: ward.createdAt.toISOString(),
        updatedAt: ward.updatedAt.toISOString(),
        beds: detailedBeds,
      };
    },
    { facilityId },
  );
}

export async function createWard(input: CreateWardInput): Promise<DetailedWardWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_WRITE);
  const facilityId = requireFacilityId();

  return withTenantTransaction(
    async (tx) => {
      const codeClash = await findWardByCode(tx, facilityId, input.code.toUpperCase());
      if (codeClash !== null) {
        throw new ConflictError("A ward with this code already exists in this facility.", {
          details: { code: input.code },
        });
      }

      const nameClash = await findWardByName(tx, facilityId, input.name);
      if (nameClash !== null) {
        throw new ConflictError("A ward with this name already exists in this facility.", {
          details: { name: input.name },
        });
      }

      let clinicId: string | null = null;
      const targetDeptId = input.clinicId ?? input.departmentId;
      if (targetDeptId) {
        const c = await tx.clinic.findFirst({ where: { id: targetDeptId, facilityId } });
        if (c) {
          clinicId = c.id;
        } else {
          const d = await tx.department.findFirst({ where: { id: targetDeptId, facilityId } });
          if (d) {
            let matchingClinic = await tx.clinic.findFirst({ where: { name: d.name, facilityId } });
            if (!matchingClinic) {
              matchingClinic = await tx.clinic.create({
                data: {
                  id: newId(),
                  facilityId,
                  name: d.name,
                  active: true,
                },
              });
            }
            clinicId = matchingClinic.id;
          }
        }
      }

      const row = await repoCreateWard(tx, {
        id: newId(),
        facilityId,
        name: input.name,
        code: input.code.toUpperCase(),
        clinicId,
        consultantId: input.consultantId ?? null,
        dailyCharge: input.dailyCharge ?? 0,
        active: input.active ?? true,
        sortOrder: input.sortOrder ?? 0,
      });

      await writeAudit(tx, {
        action: "inpatient.ward_created",
        entityType: "ward",
        entityId: row.id,
        after: { name: row.name, code: row.code, clinicId: row.clinicId },
      });

      return {
        id: row.id,
        name: row.name,
        code: row.code,
        clinicId: row.clinicId,
        departmentId: row.clinicId,
        departmentName: row.clinic?.name ?? null,
        consultantId: row.consultantId,
        consultantName: null,
        dailyCharge: Number(row.dailyCharge),
        active: row.active,
        sortOrder: row.sortOrder,
        bedCount: 0,
        occupiedCount: 0,
        availableCount: 0,
        cleaningCount: 0,
        reservedCount: 0,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    },
    { facilityId },
  );
}

export async function updateWard(id: string, input: UpdateWardInput): Promise<DetailedWardWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_WRITE);
  const facilityId = requireFacilityId();

  return withTenantTransaction(
    async (tx) => {
      const existing = await findWardById(tx, facilityId, id);
      if (existing === null) throw new NotFoundError("Ward", id);

      if (input.code && input.code.toUpperCase() !== existing.code) {
        const codeClash = await findWardByCode(tx, facilityId, input.code.toUpperCase());
        if (codeClash !== null && codeClash.id !== id) {
          throw new ConflictError("A ward with this code already exists in this facility.");
        }
      }

      if (input.name && input.name !== existing.name) {
        const nameClash = await findWardByName(tx, facilityId, input.name);
        if (nameClash !== null && nameClash.id !== id) {
          throw new ConflictError("A ward with this name already exists in this facility.");
        }
      }

      let clinicId = existing.clinicId;
      const targetDeptId = input.clinicId ?? input.departmentId;
      if (targetDeptId !== undefined) {
        if (targetDeptId === null) {
          clinicId = null;
        } else {
          const c = await tx.clinic.findFirst({ where: { id: targetDeptId, facilityId } });
          if (c) {
            clinicId = c.id;
          } else {
            const d = await tx.department.findFirst({ where: { id: targetDeptId, facilityId } });
            if (d) {
              let matchingClinic = await tx.clinic.findFirst({ where: { name: d.name, facilityId } });
              if (!matchingClinic) {
                matchingClinic = await tx.clinic.create({
                  data: { id: newId(), facilityId, name: d.name, active: true },
                });
              }
              clinicId = matchingClinic.id;
            }
          }
        }
      }

      const row = await repoUpdateWard(tx, id, {
        ...(input.name ? { name: input.name } : {}),
        ...(input.code ? { code: input.code.toUpperCase() } : {}),
        ...(targetDeptId !== undefined ? { clinicId } : {}),
        ...(input.consultantId !== undefined ? { consultantId: input.consultantId } : {}),
        ...(input.dailyCharge !== undefined ? { dailyCharge: input.dailyCharge } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });

      await writeAudit(tx, {
        action: "inpatient.ward_updated",
        entityType: "ward",
        entityId: id,
        before: { name: existing.name, code: existing.code },
        after: { name: row.name, code: row.code },
      });

      const occupants = await loadOccupants(tx, facilityId, undefined);
      let occupiedCount = 0;
      let availableCount = 0;
      let cleaningCount = 0;
      let reservedCount = 0;

      for (const bed of existing.beds) {
        if (occupants.has(bed.id) || bed.status === "Occupied") occupiedCount++;
        else if (bed.status === "Available") availableCount++;
        else if (bed.status === "Cleaning") cleaningCount++;
        else if (bed.status === "Reserved") reservedCount++;
      }

      return {
        id: row.id,
        name: row.name,
        code: row.code,
        clinicId: row.clinicId,
        departmentId: row.clinicId,
        departmentName: row.clinic?.name ?? null,
        consultantId: row.consultantId,
        consultantName: null,
        dailyCharge: Number(row.dailyCharge),
        active: row.active,
        sortOrder: row.sortOrder,
        bedCount: existing.beds.length,
        occupiedCount,
        availableCount,
        cleaningCount,
        reservedCount,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    },
    { facilityId },
  );
}

export async function deleteWard(id: string): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_WRITE);
  const facilityId = requireFacilityId();

  await withTenantTransaction(
    async (tx) => {
      const existing = await findWardById(tx, facilityId, id);
      if (existing === null) throw new NotFoundError("Ward", id);

      const bedCount = await countBedsInWard(tx, id);
      if (bedCount > 0) {
        throw new ConflictError("Cannot delete a ward with configured beds. Please remove or reassign beds first.", {
          details: { bedCount },
        });
      }

      await repoDeleteWard(tx, id);
      await writeAudit(tx, {
        action: "inpatient.ward_deleted",
        entityType: "ward",
        entityId: id,
        before: { name: existing.name, code: existing.code },
      });
    },
    { facilityId },
  );
}

/* ---------------------------------------------------- bed management */

export async function listDetailedBeds(wardId?: string): Promise<DetailedBedWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const beds = await findBedsByWard(tx, facilityId, wardId);
      const occupants = await loadOccupants(tx, facilityId, undefined);
      const consultants = await consultantIndex(tx, [...occupants.values()]);

      return beds.map((bed) => {
        const occupant = occupants.get(bed.id);
        const since = occupant === undefined ? null : (occupant.bedChargeStartsAt ?? occupant.admittedAt);
        const consultant = occupant === undefined ? undefined : displayName(consultants, occupant.consultantId);
        const isOccupied = occupant !== undefined || bed.status === "Occupied";

        return {
          id: bed.id,
          wardId: bed.wardId,
          wardName: bed.ward.name,
          wardCode: bed.ward.code,
          label: bed.label,
          status: (isOccupied ? "Occupied" : bed.status) as BedStatusWire,
          dailyCharge: Number(bed.dailyCharge),
          notes: bed.notes,
          active: bed.active,
          sortOrder: bed.sortOrder,
          ...(occupant === undefined
            ? {}
            : {
                patientEmrId: occupant.patient.emrId,
                patientName: `${occupant.patient.firstName} ${occupant.patient.lastName}`,
                admissionId: occupant.admissionId,
              }),
          ...(since === null ? {} : { admittedAt: since.toISOString() }),
          ...(consultant === undefined ? {} : { consultant }),
          createdAt: bed.createdAt.toISOString(),
          updatedAt: bed.updatedAt.toISOString(),
        };
      });
    },
    { facilityId },
  );
}

export async function getBedDetails(id: string): Promise<DetailedBedWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const bed = await findBedById(tx, facilityId, id);
      if (bed === null) throw new NotFoundError("Bed", id);

      const occupant = await findActiveAdmissionForBed(tx, facilityId, id);
      const consultant = occupant?.consultantId
        ? (await findConsultants(tx, [occupant.consultantId]))[0]
        : undefined;

      const isOccupied = occupant !== null || bed.status === "Occupied";
      const since = occupant === null ? null : (occupant.bedChargeStartsAt ?? occupant.admittedAt);

      return {
        id: bed.id,
        wardId: bed.wardId,
        wardName: bed.ward.name,
        wardCode: bed.ward.code,
        label: bed.label,
        status: (isOccupied ? "Occupied" : bed.status) as BedStatusWire,
        dailyCharge: Number(Number(bed.dailyCharge) > 0 ? bed.dailyCharge : bed.ward.dailyCharge),
        notes: bed.notes,
        active: bed.active,
        sortOrder: bed.sortOrder,
        ...(occupant === null
          ? {}
          : {
              patientEmrId: occupant.patient.emrId,
              patientName: `${occupant.patient.firstName} ${occupant.patient.lastName}`,
              admissionId: occupant.admissionId,
              diagnosis: occupant.diagnosis,
            }),
        ...(since === null ? {} : { admittedAt: since.toISOString() }),
        ...(consultant ? { consultant: toName(consultant) } : {}),
        createdAt: bed.createdAt.toISOString(),
        updatedAt: bed.updatedAt.toISOString(),
      };
    },
    { facilityId },
  );
}

export async function createBed(input: CreateBedInput): Promise<DetailedBedWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_WRITE);
  const facilityId = requireFacilityId();

  return withTenantTransaction(
    async (tx) => {
      const ward = await findWardById(tx, facilityId, input.wardId);
      if (ward === null) throw new NotFoundError("Ward", input.wardId);

      const labelClash = await findBedByLabel(tx, facilityId, input.label);
      if (labelClash !== null) {
        throw new ConflictError("A bed with this label already exists in this facility.", {
          details: { label: input.label },
        });
      }

      const row = await repoCreateBed(tx, {
        id: newId(),
        facilityId,
        wardId: input.wardId,
        label: input.label,
        status: input.status ?? "Available",
        dailyCharge: input.dailyCharge ?? ward.dailyCharge,
        notes: input.notes ?? null,
        active: input.active ?? true,
        sortOrder: input.sortOrder ?? 0,
      });

      await writeAudit(tx, {
        action: "inpatient.bed_created",
        entityType: "bed",
        entityId: row.id,
        after: { label: row.label, wardId: row.wardId, status: row.status },
      });

      return {
        id: row.id,
        wardId: ward.id,
        wardName: ward.name,
        wardCode: ward.code,
        label: row.label,
        status: row.status as BedStatusWire,
        dailyCharge: Number(row.dailyCharge),
        notes: row.notes,
        active: row.active,
        sortOrder: row.sortOrder,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    },
    { facilityId },
  );
}

export async function updateBed(id: string, input: UpdateBedInput): Promise<DetailedBedWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_WRITE);
  const facilityId = requireFacilityId();

  return withTenantTransaction(
    async (tx) => {
      const existing = await findBedById(tx, facilityId, id);
      if (existing === null) throw new NotFoundError("Bed", id);

      if (input.label && input.label !== existing.label) {
        const labelClash = await findBedByLabel(tx, facilityId, input.label);
        if (labelClash !== null && labelClash.id !== id) {
          throw new ConflictError("A bed with this label already exists in this facility.");
        }
      }

      const occupant = await findActiveAdmissionForBed(tx, facilityId, id);
      if (occupant !== null && input.status && input.status !== "Occupied") {
        throw new ConflictError("Cannot change status of a bed with an active patient. Discharge the patient first.");
      }

      const row = await repoUpdateBed(tx, id, {
        ...(input.label ? { label: input.label } : {}),
        ...(input.dailyCharge !== undefined ? { dailyCharge: input.dailyCharge } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });

      await writeAudit(tx, {
        action: "inpatient.bed_updated",
        entityType: "bed",
        entityId: id,
        before: { label: existing.label, status: existing.status },
        after: { label: row.label, status: row.status },
      });

      return {
        id: row.id,
        wardId: existing.ward.id,
        wardName: existing.ward.name,
        wardCode: existing.ward.code,
        label: row.label,
        status: row.status as BedStatusWire,
        dailyCharge: Number(row.dailyCharge),
        notes: row.notes,
        active: row.active,
        sortOrder: row.sortOrder,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
    },
    { facilityId },
  );
}

export async function deleteBed(id: string): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_WRITE);
  const facilityId = requireFacilityId();

  await withTenantTransaction(
    async (tx) => {
      const existing = await findBedById(tx, facilityId, id);
      if (existing === null) throw new NotFoundError("Bed", id);

      const occupant = await findActiveAdmissionForBed(tx, facilityId, id);
      if (occupant !== null || existing.status === "Occupied") {
        throw new ConflictError("Cannot delete an occupied bed with an active admission.");
      }

      await repoDeleteBed(tx, id);
      await writeAudit(tx, {
        action: "inpatient.bed_deleted",
        entityType: "bed",
        entityId: id,
        before: { label: existing.label, wardId: existing.wardId },
      });
    },
    { facilityId },
  );
}

/* ---------------------------------------------------- discharge */

export async function dischargeAdmission(
  admissionIdentifier: string,
  input: DischargeAdmissionInput,
): Promise<AdmissionWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.INPATIENT_DISCHARGE);
  const facilityId = requireFacilityId();

  return withTenantTransaction(
    async (tx) => {
      const admission = await findAdmissionByIdOrBusinessId(tx, facilityId, admissionIdentifier);
      if (admission === null) throw new NotFoundError("Admission", admissionIdentifier);

      if (admission.dischargedAt !== null) {
        throw new ConflictError("This admission has already been discharged.");
      }

      const now = new Date();
      const updated = await repoDischargeAdmission(tx, admission.id, {
        dischargeType: input.dischargeType,
        dischargeSummary: input.dischargeSummary ?? null,
        dischargedToFacilityName: input.dischargedToFacilityName ?? null,
        dischargedAt: now,
        dischargeFormCompletedAt: now,
      });

      // Free the bed if assigned
      if (admission.bedId) {
        await tx.bed.update({
          where: { id: admission.bedId },
          data: {
            status: input.nextBedStatus ?? "Cleaning",
            reservedForPatientId: null,
            reservedUntil: null,
          },
        });
      }

      await writeAudit(tx, {
        action: "inpatient.discharged",
        entityType: "admission",
        entityId: admission.id,
        businessId: admission.admissionId,
        after: { dischargeType: input.dischargeType, bedId: admission.bedId },
      });

      const consultants = await consultantIndex(tx, [updated]);
      return toAdmissionWire(updated, consultants);
    },
    { facilityId },
  );
}

