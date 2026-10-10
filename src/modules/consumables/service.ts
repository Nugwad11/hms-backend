/**
 * Consumables — service.
 *
 * §1.2's consumable read surface, one plain `{ data }` list (the consumables
 * page renders its queues whole and filters its tabs client-side):
 *
 *   GET /consumable-requests → requests newest-first, `?patient=`
 *
 * ## Wire `id` is the business id
 *
 * `consumable_requests.consumableRequestId` (`NDC/YY/MM/NNNN`, §1.6) is the
 * identity the frontend knows; the row UUID has no wire home — the same rule as
 * labs' `LAB/…`, procedures' `RQ…` and imaging's `SC…`.
 *
 * ## Ordering
 *
 * The mock's `consumableRequests` array is hand-ordered (not by `requestedAt`,
 * not by id), and the consumables page does not sort it — it renders the array
 * as-is and only filters by tab. There is therefore no contract order to
 * reproduce, so the read is the codebase's newest-first convention
 * (`requestedAt DESC, id DESC`); the divergence is recorded in
 * `BUILD_STATUS.md`.
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * `quantity`, `batch` and `cancelReason` drop out when their column is null —
 * `?:` in `lib/types.ts` means absent, and `exactOptionalPropertyTypes` forbids
 * writing `undefined` into them.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { findConsumableRequests, type ConsumableRequestRow } from "./repository.js";
import type { ConsumableRequestWire, ConsumableRequestsQuery } from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union
 * at the boundary has already proven the value is one of the two; the EMR
 * pattern decides which predicate builds, and the EMR branch requires a live
 * patient — a deleted patient's requests must not be discoverable.
 */
function patientScope(patient: string | undefined): {
  patient?: { emrId: string; deletedAt: null };
  patientId?: string;
} {
  if (patient === undefined) return {};
  return PATIENT_EMR_ID.test(patient)
    ? { patient: { emrId: patient, deletedAt: null } }
    : { patientId: patient };
}

function toConsumableRequestWire(row: ConsumableRequestRow): ConsumableRequestWire {
  return {
    id: row.consumableRequestId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    item: row.item,
    onCombo: row.onCombo,
    businessUnit: row.businessUnit,
    // The registry's vocabulary, passed through verbatim; the page renders it.
    state: row.state as ConsumableRequestWire["state"],
    ...(row.quantity === null ? {} : { quantity: row.quantity }),
    ...(row.batch === null ? {} : { batch: row.batch }),
    requestedAt: row.requestedAt.toISOString(),
    ...(row.cancelReason === null ? {} : { cancelReason: row.cancelReason }),
  };
}

/** `GET /api/v1/consumable-requests` — the consumable queues, newest first. */
export function listConsumableRequests(
  query: ConsumableRequestsQuery,
): Promise<ConsumableRequestWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findConsumableRequests(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      return rows.map(toConsumableRequestWire);
    },
    { facilityId },
  );
}