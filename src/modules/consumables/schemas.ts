/**
 * Consumables — wire schemas.
 *
 * §1.2's consumable read surface (`GET /consumable-requests`, `?patient=`)
 * declares the consumables block of `hms-frontend/lib/types.ts`
 * (`ConsumableRequest`) mapped onto `consumable_requests`. Deliberate
 * divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - **Wire `id` is the `consumableRequestId` business id**
 *     (`NDC/YY/MM/NNNN`, the §1.6 series), not the row UUID. The row UUID has
 *     no wire home — the same rule as labs' `LAB/…`, procedures' `RQ…` and
 *     pharmacy's `RX/…`.
 *   - **`state` keeps the contract's values verbatim** — `"Open" | "Filled" |
 *     "Completed" | "Cancelled"`, matching `CONSUMABLE_STATES`.
 *   - Every optional (`?:`) contract field — `quantity`, `batch`,
 *     `cancelReason` — is omitted when absent, never sent as `null`.
 *
 * There is no `?state=`: the consumables page filters its tabs client-side
 * against the full list, so a server-side pill would be a second, divergent
 * filter.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`, nothing else. `consumablesFor()` exists
 * in the mock, so the read surface serves it: an EMR id or a patient UUID
 * (ADR-004). `.strip()` keeps the wire tolerant of unknown query parameters —
 * a browser link or a future frontend version may send a key this server does
 * not know yet, and rejecting the request for it would turn a harmless
 * addition into an outage.
 */
export const consumableRequestsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type ConsumableRequestsQuery = z.infer<typeof consumableRequestsQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

/**
 * The contract's `state` union, verbatim. Matches `CONSUMABLE_STATES` in
 * `shared/status-registry.ts` exactly.
 */
export type ConsumableStateWire = "Open" | "Filled" | "Completed" | "Cancelled";

export interface ConsumableRequestWire {
  /** The `NDC/YY/MM/NNNN` business id, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  item: string;
  /** True when requested on a combo ("Request Item on Combo"). */
  onCombo: boolean;
  businessUnit: string;
  state: ConsumableStateWire;
  /** Recorded at fill time; omitted until then. */
  quantity?: number;
  /** The batch dispensed against; omitted until filled. */
  batch?: string;
  requestedAt: string;
  cancelReason?: string;
}