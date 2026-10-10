/**
 * Physiotherapy — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's physiotherapy list:
 *
 *   - `findPhysiotherapySessions` — registration order (`physiotherapyId ASC,
 *     id ASC`), the mock's `physiotherapySessions` export order. The page does
 *     not sort: it partitions the returned array into "Upcoming" and "Past" by
 *     `bookedAt` against today, so registration order is what renders within
 *     each group. `id ASC` breaks the (theoretical) tie between two rows that
 *     share a business id so the order is total.
 *
 * Every read carries `facilityId` explicitly and resolves one relation in its
 * `include`: `patient` (the §1.2 `patientEmrId` / `patientName` embed). No
 * `select` on the session: the fake resolves includes structurally, and these
 * rows are read once per request into a shaped interface anyway.
 *
 * `therapistId` has a Prisma relation but no contract home — the wire never
 * renders who delivered a session — so it is never selected.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields the physiotherapy list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** A `physiotherapy_sessions` row as the wire reads it, patient embedded. */
export interface PhysiotherapySessionRow {
  /** The row UUID — the wire never sees it (its `id` is `physiotherapyId`). */
  id: string;
  physiotherapyId: string;
  bookedAt: Date;
  sessionsAvailable: number;
  notes: string | null;
  patient: EmbeddedPatient;
}

const physiotherapySessionInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.PhysiotherapySessionInclude;

/**
 * The registration list in registration order. `id ASC` breaks a business-id
 * tie so two rows can never swap places between reads.
 */
export function findPhysiotherapySessions(
  tx: Tx,
  where: Prisma.PhysiotherapySessionWhereInput,
): Promise<PhysiotherapySessionRow[]> {
  return tx.physiotherapySession.findMany({
    where,
    orderBy: [{ physiotherapyId: "asc" }, { id: "asc" }],
    include: physiotherapySessionInclude,
  });
}