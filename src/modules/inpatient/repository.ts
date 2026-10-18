/**
 * Inpatient — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file owns
 * the query shapes. Three reads serve §1.2's three lists:
 *
 *   - `findWards` — wards in board order (`sortOrder, name`) with their active
 *     beds nested in bed order (`sortOrder, label`). This one query feeds both
 *     `GET /wards` and `GET /beds`: the beds route flattens the same tree in the
 *     same order, exactly as the mock's `allBeds()` walked `WARDS → beds`.
 *   - `findAdmissions` — admissions newest-first (`requestedAt DESC, id DESC`),
 *     patient embedded. The same query answers the admission list *and* resolves
 *     bed occupants (an open bedded admission), so "who is in this bed" never
 *     needs a `bed.findMany` join the fake would have to grow for.
 *   - `findConsultants` — one batched lookup for every `consultantId` on the
 *     page. `admissions.consultantId` has no Prisma relation (schema note: the
 *     column is a plain foreign key), so the display name is composed from the
 *     `users` row exactly as appointments composes a clinician name.
 *
 * No `select` here: the fake resolves includes structurally, and these rows are
 * read once per request into a shaped interface anyway.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** A `beds` row as the wire reads it (scalars only — occupant arrives separately). */
export interface BedRow {
  id: string;
  label: string;
  status: string;
}

/** A `wards` row with its ordered, active-only beds attached. */
export interface WardRow {
  name: string;
  beds: BedRow[];
}

/** An `admissions` row with the patient embedded (EMR id + name for the wire). */
export interface AdmissionRow {
  admissionId: string;
  bedId: string | null;
  consultantId: string | null;
  requestedAt: Date;
  admittedAt: Date | null;
  bedChargeStartsAt: Date | null;
  dischargeType: string | null;
  dischargedAt: Date | null;
  patient: { emrId: string; firstName: string; lastName: string };
}

/** A `users` row narrowed to the parts a consultant's display name needs. */
export interface ConsultantRow {
  id: string;
  title: string | null;
  firstName: string;
  lastName: string;
}

export interface AdmissionBedRow {
  id: string;
  wardId: string;
  status: string;
  active: boolean;
  reservedForPatientId: string | null;
  reservedUntil: Date | null;
  ward: {
    active: boolean;
    consultantId: string | null;
  };
}

export interface CreatedAdmissionRow extends AdmissionRow {
  id: string;
}

/** The nested bed list: live beds only, in the order the board draws them. */
const wardInclude = {
  beds: {
    where: { active: true },
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
  },
} satisfies Prisma.WardInclude;

/** Wards for the board — `?active=` has no wire here, so active-only always. */
export function findWards(tx: Tx, where: Prisma.WardWhereInput): Promise<WardRow[]> {
  return tx.ward.findMany({
    where,
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: wardInclude,
  });
}

const admissionInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.AdmissionInclude;

/**
 * Admissions, newest-first. `id DESC` breaks `requestedAt` ties so two requests
 * logged in the same second still have a deterministic, pageable-stable order.
 */
export function findAdmissions(tx: Tx, where: Prisma.AdmissionWhereInput): Promise<AdmissionRow[]> {
  return tx.admission.findMany({
    where,
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    include: admissionInclude,
  });
}

/**
 * Batched consultant lookup — one `IN (...)` per request, never one per row.
 * An empty id list short-circuits: `id: { in: [] }` would be a real query that
 * can only answer nothing.
 */
export function findConsultants(tx: Tx, ids: string[]): Promise<ConsultantRow[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return tx.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true, firstName: true, lastName: true },
  });
}

export function findPatientForAdmission(
  tx: Tx,
  facilityId: string,
  emrId: string,
): Promise<{ id: string } | null> {
  return tx.patient.findFirst({
    where: { facilityId, emrId, deletedAt: null },
    select: { id: true },
  });
}

export function findAdmissionBed(
  tx: Tx,
  facilityId: string,
  bedId: string,
): Promise<AdmissionBedRow | null> {
  return tx.bed.findFirst({
    where: { id: bedId, facilityId },
    select: {
      id: true,
      wardId: true,
      status: true,
      active: true,
      reservedForPatientId: true,
      reservedUntil: true,
      ward: { select: { active: true, consultantId: true } },
    },
  });
}

export function findOpenPatientAdmission(
  tx: Tx,
  facilityId: string,
  patientId: string,
): Promise<{ id: string } | null> {
  return tx.admission.findFirst({
    where: { facilityId, patientId, admittedAt: { not: null }, dischargedAt: null },
    select: { id: true },
  });
}

export function findOpenBedAdmission(
  tx: Tx,
  facilityId: string,
  bedId: string,
): Promise<{ id: string } | null> {
  return tx.admission.findFirst({
    where: { facilityId, bedId, admittedAt: { not: null }, dischargedAt: null },
    select: { id: true },
  });
}

export async function claimAdmissionBed(tx: Tx, facilityId: string, bedId: string): Promise<boolean> {
  const result = await tx.bed.updateMany({
    where: { id: bedId, facilityId, active: true, status: "Available" },
    data: { status: "Occupied", reservedForPatientId: null, reservedUntil: null },
  });
  return result.count === 1;
}

export function createAdmissionRow(
  tx: Tx,
  data: {
    id: string;
    facilityId: string;
    admissionId: string;
    patientId: string;
    wardId: string;
    bedId: string;
    consultantId: string | null;
    referringDoctorName: string | null;
    diagnosis: string | null;
    requestedAt: Date;
    admittedAt: Date;
    bedChargeStartsAt: Date;
    createdAt: Date;
    updatedAt: Date;
  },
): Promise<CreatedAdmissionRow> {
  return tx.admission.create({ data, include: admissionInclude });
}

/* -------------------------------------------------- ward management queries */

export function findWardById(tx: Tx, facilityId: string, id: string) {
  return tx.ward.findFirst({
    where: { id, facilityId },
    include: {
      clinic: { select: { id: true, name: true } },
      beds: {
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
      },
    },
  });
}

export function findWardByCode(tx: Tx, facilityId: string, code: string) {
  return tx.ward.findFirst({
    where: { facilityId, code },
  });
}

export function findWardByName(tx: Tx, facilityId: string, name: string) {
  return tx.ward.findFirst({
    where: { facilityId, name },
  });
}

export function findAllWards(tx: Tx, facilityId: string) {
  return tx.ward.findMany({
    where: { facilityId },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      clinic: { select: { id: true, name: true } },
      beds: {
        orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
      },
    },
  });
}

export function createWard(tx: Tx, data: Prisma.WardUncheckedCreateInput) {
  return tx.ward.create({
    data,
    include: {
      clinic: { select: { id: true, name: true } },
      beds: true,
    },
  });
}

export function updateWard(tx: Tx, id: string, data: Prisma.WardUncheckedUpdateInput) {
  return tx.ward.update({
    where: { id },
    data,
    include: {
      clinic: { select: { id: true, name: true } },
      beds: true,
    },
  });
}

export function deleteWard(tx: Tx, id: string) {
  return tx.ward.delete({
    where: { id },
  });
}

export function countBedsInWard(tx: Tx, wardId: string): Promise<number> {
  return tx.bed.count({
    where: { wardId },
  });
}

/* --------------------------------------------------- bed management queries */

export function findBedById(tx: Tx, facilityId: string, id: string) {
  return tx.bed.findFirst({
    where: { id, facilityId },
    include: {
      ward: {
        select: {
          id: true,
          name: true,
          code: true,
          dailyCharge: true,
        },
      },
    },
  });
}

export function findBedByLabel(tx: Tx, facilityId: string, label: string) {
  return tx.bed.findFirst({
    where: { facilityId, label },
  });
}

export function findBedsByWard(tx: Tx, facilityId: string, wardId?: string) {
  return tx.bed.findMany({
    where: {
      facilityId,
      ...(wardId ? { wardId } : {}),
    },
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
    include: {
      ward: {
        select: {
          id: true,
          name: true,
          code: true,
        },
      },
    },
  });
}

export function createBed(tx: Tx, data: Prisma.BedUncheckedCreateInput) {
  return tx.bed.create({
    data,
    include: {
      ward: {
        select: {
          id: true,
          name: true,
          code: true,
        },
      },
    },
  });
}

export function updateBed(tx: Tx, id: string, data: Prisma.BedUncheckedUpdateInput) {
  return tx.bed.update({
    where: { id },
    data,
    include: {
      ward: {
        select: {
          id: true,
          name: true,
          code: true,
        },
      },
    },
  });
}

export function deleteBed(tx: Tx, id: string) {
  return tx.bed.delete({
    where: { id },
  });
}

export function findActiveAdmissionForBed(tx: Tx, facilityId: string, bedId: string) {
  return tx.admission.findFirst({
    where: {
      facilityId,
      bedId,
      admittedAt: { not: null },
      dischargedAt: null,
    },
    include: {
      patient: {
        select: {
          id: true,
          emrId: true,
          firstName: true,
          lastName: true,
          dateOfBirth: true,
          gender: true,
        },
      },
    },
  });
}

export function findAdmissionByIdOrBusinessId(tx: Tx, facilityId: string, identifier: string) {
  return tx.admission.findFirst({
    where: {
      facilityId,
      OR: [{ id: identifier }, { admissionId: identifier }],
    },
    include: {
      patient: {
        select: {
          id: true,
          emrId: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  });
}

export function dischargeAdmission(
  tx: Tx,
  id: string,
  data: {
    dischargeType: string;
    dischargeSummary: string | null;
    dischargedToFacilityName: string | null;
    dischargedAt: Date;
    dischargeFormCompletedAt: Date;
  },
) {
  return tx.admission.update({
    where: { id },
    data,
    include: admissionInclude,
  });
}

