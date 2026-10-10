/**
 * Physiotherapy — service.
 *
 * §1.2's physiotherapy read surface, one plain `{ data }` list (the page
 * partitions the worklist into upcoming and past itself):
 *
 *   GET /physiotherapy → registrations in registration order, `?patient=`
 *
 * ## Wire `id` is the business id
 *
 * `physiotherapy_sessions.physiotherapyId` (`PT/YY/MM/NNNN`) is the identity
 * the frontend knows; the row UUID has no wire home — same rule as
 * appointments' `APT/…` and admissions' `ADM/…`.
 *
 * ## The contract's optional field is omitted, never `null`
 *
 * `notes` drops out when its column is null — `?:` in `lib/types.ts` means
 * absent.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { findPhysiotherapySessions, type PhysiotherapySessionRow } from "./repository.js";
import type { PhysiotherapyQuery, PhysiotherapySessionWire } from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union
 * at the boundary has already proven the value is one of the two; the EMR
 * pattern decides which predicate builds, and the EMR branch requires a live
 * patient — a deleted patient's registrations must not be discoverable.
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

function toPhysiotherapyWire(row: PhysiotherapySessionRow): PhysiotherapySessionWire {
  return {
    id: row.physiotherapyId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    bookedAt: row.bookedAt.toISOString(),
    sessionsAvailable: row.sessionsAvailable,
    ...(row.notes === null ? {} : { notes: row.notes }),
  };
}

/** `GET /api/v1/physiotherapy` — the registration list, registration order. */
export function listPhysiotherapySessions(
  query: PhysiotherapyQuery,
): Promise<PhysiotherapySessionWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findPhysiotherapySessions(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      return rows.map(toPhysiotherapyWire);
    },
    { facilityId },
  );
}