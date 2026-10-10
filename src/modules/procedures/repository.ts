/**
 * Procedures — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's procedure list:
 *
 *   - `findProcedureRequests` — newest-first (`requestedAt DESC, id DESC`).
 *     `id DESC` breaks same-second ties so two requests logged together stay
 *     deterministic; the service then applies the page's status rank as a
 *     stable sort.
 *
 * Every read carries `facilityId` explicitly and resolves six relations in one
 * `include`: `patient` (the §1.2 `patientEmrId` / `patientName` embed), the
 * theatre `resources`, the `consumables` used, the `medications` administered,
 * the `notes` recorded and the live `attachments`. Every nested list is
 * ordered by a stable column so the payload is deterministic — the child
 * tables carry no `sortOrder`, so `createdAt ASC, id ASC` is insertion order
 * with the row UUID breaking ties (`notes` orders by `at`). Attachments are
 * filtered to live rows (`deletedAt: null`). No `select` on the request: the
 * fake resolves includes structurally, and these rows are read once per
 * request into a shaped interface anyway.
 *
 * `requestedById`, `startedById`, `concludedById` and `procedureTypeId` have
 * **Prisma relations but no contract home** — the wire never renders who
 * ordered, started or concluded a request — so they are never selected.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields the procedure list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** One `procedure_resources` row as the wire reads it. */
export interface ProcedureResourceRow {
  role: string;
  /** The `staffName` column; the contract calls it `staff`. */
  staffName: string;
}

/** One `procedure_consumables` row as the wire reads it. */
export interface ProcedureConsumableRow {
  /** The `item` column; the contract calls it `name`. */
  item: string;
  quantity: number;
}

/** One `procedure_medications` row, rendered to a display string. */
export interface ProcedureMedicationRow {
  drug: string;
  dose: string | null;
  route: string | null;
}

/** One `procedure_notes` row as the wire reads it. */
export interface ProcedureNoteRow {
  /** The row UUID — the wire never sees it fabricated. */
  id: string;
  specialty: string;
  noteType: string;
  body: string;
  at: Date;
}

/** One live `attachments` row — only the filename ships. */
export interface ProcedureAttachmentRow {
  fileName: string;
}

/** A `procedure_requests` row as the wire reads it, all relations embedded. */
export interface ProcedureRequestRow {
  /** The row UUID — the wire never sees it (its `id` is `procedureId`). */
  id: string;
  procedureId: string;
  location: string;
  businessUnit: string;
  category: string | null;
  procedureName: string;
  primaryDiagnosis: string | null;
  requestNote: string | null;
  referredBy: string | null;
  status: string;
  billing: string;
  orderedVia: string;
  requestedAt: Date;
  patient: EmbeddedPatient;
  resources: ProcedureResourceRow[];
  consumables: ProcedureConsumableRow[];
  medications: ProcedureMedicationRow[];
  notes: ProcedureNoteRow[];
  attachments: ProcedureAttachmentRow[];
}

const procedureRequestInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
  // The child tables carry no `sortOrder`, so insertion order is `createdAt`
  // with the row UUID breaking ties. `notes` orders by their authored `at`.
  resources: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  consumables: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  medications: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  notes: { orderBy: [{ at: "asc" }, { id: "asc" }] },
  attachments: {
    where: { deletedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.ProcedureRequestInclude;

/**
 * The procedure list newest-first. `id DESC` breaks `requestedAt` ties so two
 * requests logged in the same instant still have a deterministic order; the
 * service applies the page's status rank on top as a stable sort.
 */
export function findProcedureRequests(
  tx: Tx,
  where: Prisma.ProcedureRequestWhereInput,
): Promise<ProcedureRequestRow[]> {
  return tx.procedureRequest.findMany({
    where,
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    include: procedureRequestInclude,
  });
}