/**
 * Imaging — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's imaging list:
 *
 *   - `findImagingRequests` — newest-first (`requestedAt DESC, id DESC`), the
 *     order `imagingFor()` sorts the imaging page into; `id DESC` breaks
 *     same-second ties so two requests logged together stay deterministic.
 *
 * Every read carries `facilityId` explicitly and resolves two relations in
 * one `include`: `patient` (the §1.2 `patientEmrId` / `patientName` embed)
 * and `attachments` — the implicit m2m from `attachments.imagingRequests`,
 * filtered to live rows (`deletedAt: null`) and ordered by `createdAt ASC`,
 * so the filenames read in upload order. No `select` on the request: the
 * fake resolves includes structurally, and these rows are read once per
 * request into a shaped interface anyway.
 *
 * `requestedById`, `reportedById` and `approvedById` have **Prisma
 * relations** but no contract home — the wire never renders who ordered or
 * signed a study — so they are never selected.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields the imaging list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** One `attachments` row as the wire reads it (only the filename ships). */
export interface AttachmentRow {
  fileName: string;
}

/** An `imaging_requests` row as the wire reads it, patient + files embedded. */
export interface ImagingRequestRow {
  /** The row UUID — the wire never sees it (its `id` is `imagingRequestId`). */
  id: string;
  imagingRequestId: string;
  investigation: string;
  businessUnit: string;
  orderedVia: string;
  requestedAt: Date;
  state: string;
  capturedAt: Date | null;
  reportNotes: string | null;
  approvedAt: Date | null;
  rejectedReason: string | null;
  patient: EmbeddedPatient;
  attachments: AttachmentRow[];
}

const imagingRequestInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
  attachments: {
    where: { deletedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.ImagingRequestInclude;

/**
 * The imaging list newest-first. `id DESC` breaks `requestedAt` ties so two
 * requests logged in the same instant still have a deterministic order.
 */
export function findImagingRequests(
  tx: Tx,
  where: Prisma.ImagingRequestWhereInput,
): Promise<ImagingRequestRow[]> {
  return tx.imagingRequest.findMany({
    where,
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    include: imagingRequestInclude,
  });
}

export function findPatientByEmrOrId(
  tx: Tx,
  facilityId: string,
  patient: string,
): Promise<{ id: string; emrId: string; firstName: string; lastName: string } | null> {
  const isEmr = /^EMR\/\d{2}\/\d{2}\/\d{4}$/.test(patient);
  return tx.patient.findFirst({
    where: isEmr
      ? { facilityId, emrId: patient, deletedAt: null }
      : { facilityId, id: patient, deletedAt: null },
    select: { id: true, emrId: true, firstName: true, lastName: true },
  });
}

export function createImagingRequestRow(
  tx: Tx,
  data: Prisma.ImagingRequestUncheckedCreateInput,
): Promise<ImagingRequestRow> {
  return tx.imagingRequest.create({
    data,
    include: imagingRequestInclude,
  });
}
