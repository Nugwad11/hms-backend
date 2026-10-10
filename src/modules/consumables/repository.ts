/**
 * Consumables — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's consumable list:
 *
 *   - `findConsumableRequests` — newest-first (`requestedAt DESC, id DESC`),
 *     the conventional clinical-list order; `id DESC` breaks same-instant ties
 *     so two requests logged together stay deterministic.
 *
 * The contract's `consumablesFor()` does not sort — its mock array mixes
 * request ages — so no page order is being reproduced here; `requestedAt DESC`
 * is the codebase-wide convention (laboratory, imaging, pharmacy). The
 * divergence is recorded in `BUILD_STATUS.md`.
 *
 * Every read carries `facilityId` explicitly and resolves one relation in its
 * `include`: `patient` (the §1.2 `patientEmrId` / `patientName` embed). No
 * `select` on the request: the fake resolves includes structurally, and these
 * rows are read once per request into a shaped interface anyway.
 *
 * `requestedById` and `clinicId` have Prisma relations but no contract home —
 * the wire never renders who raised a request or from which clinic — so
 * neither is selected.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields the consumable list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** A `consumable_requests` row as the wire reads it, patient embedded. */
export interface ConsumableRequestRow {
  /** The row UUID — the wire never sees it (its `id` is `consumableRequestId`). */
  id: string;
  consumableRequestId: string;
  item: string;
  onCombo: boolean;
  businessUnit: string;
  state: string;
  quantity: number | null;
  batch: string | null;
  requestedAt: Date;
  cancelReason: string | null;
  patient: EmbeddedPatient;
}

const consumableRequestInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.ConsumableRequestInclude;

/**
 * The consumable list newest-first. `id DESC` breaks `requestedAt` ties so two
 * requests logged in the same instant still have a deterministic order.
 */
export function findConsumableRequests(
  tx: Tx,
  where: Prisma.ConsumableRequestWhereInput,
): Promise<ConsumableRequestRow[]> {
  return tx.consumableRequest.findMany({
    where,
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    include: consumableRequestInclude,
  });
}