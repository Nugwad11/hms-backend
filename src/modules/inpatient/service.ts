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
  createAdmissionRow,
  findAdmissionBed,
  findAdmissions,
  findOpenBedAdmission,
  findConsultants,
  findOpenPatientAdmission,
  findPatientForAdmission,
  findWards,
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
  DischargeWire,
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
