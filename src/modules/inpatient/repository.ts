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
