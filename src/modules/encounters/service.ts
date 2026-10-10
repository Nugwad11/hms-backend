/**
 * Encounters — service.
 *
 * `GET /api/v1/encounters` returns the clinic queue: a plain `{ data }` list,
 * not a `Paginated` one. §1.2's mock export is a bare array, and the report
 * page renders the whole list and filters `?state=` client-side, so paging the
 * API would be ceremony over a bounded queue.
 *
 * Ordering mirrors the report page's sort ("Any encounter still open sorts
 * first, most recent first within each group"): the repository already returns
 * `scheduledAt DESC, id DESC`, and `Array.prototype.sort` is stable, so a
 * stable sort by open-rank keeps each rank group in most-recent-first order.
 */
import type { Prisma } from "@prisma/client";
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { findEncounters, type EncounterRow } from "./repository.js";
import type { EncounterReferredTo, EncountersQuery, EncounterWire } from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/** States the report treats as "open" (sorted ahead of completed/cancelled). */
const OPEN_STATES = new Set(["Scheduled", "Checked in", "In progress"]);

/**
 * 0 while the chart is open, 1 once concluded or cancelled — the report page's
 * `openRank`, copied so the API's order and the page's order cannot drift.
 */
function openRank(state: string): number {
  return OPEN_STATES.has(state) ? 0 : 1;
}

/**
 * The `?patient=` filter. `z.union([patientEmrIdSchema, z.uuid()])` already
 * guarantees the value is one of the two shapes at the boundary; the union's
 * *strict* discriminator is the EMR pattern, so re-testing it here is what
 * decides which predicate to build. The EMR branch also requires the patient
 * to be live — a deleted patient's record must not be discoverable.
 */
function patientScope(patient: string | undefined): Prisma.EncounterWhereInput {
  if (patient === undefined) return {};
  return PATIENT_EMR_ID.test(patient)
    ? { patient: { emrId: patient, deletedAt: null } }
    : { patientId: patient };
}

/**
 * The mock's clinician strings ("Dr. A. Okonkwo") are display names; the real
 * source is the `users` row, so we compose one from its parts, as appointments
 * does.
 */
function clinicianName(clinician: NonNullable<EncounterRow["clinician"]>): string {
  return [clinician.title, clinician.firstName, clinician.lastName].filter(Boolean).join(" ");
}

function toEncounterWire(row: EncounterRow): EncounterWire {
  return {
    id: row.encounterId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    clinic: row.clinic?.name ?? null,
    clinician: row.clinician === null ? null : clinicianName(row.clinician),
    type: row.encounterType as EncounterWire["type"],
    state: row.state as EncounterWire["state"],
    scheduledAt: row.scheduledAt.toISOString(),
    // Optional in the contract: omit, do not send null.
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt.toISOString() }),
    ...(row.concludedAt === null ? {} : { concludedAt: row.concludedAt.toISOString() }),
    // `currentStep` only tells a story while the chart is underway; the column
    // defaults to 1 for every row, which would read as "chart at step 1" for a
    // chart nobody started. Match the mock: checked-in / in-progress only.
    ...(row.state === "Checked in" || row.state === "In progress" ? { currentStep: row.currentStep } : {}),
    signedOff: row.signedOff,
    ...(row.primaryDiagnosis === null ? {} : { primaryDiagnosis: row.primaryDiagnosis }),
    ...(row.referredTo === null ? {} : { referredTo: row.referredTo as EncounterReferredTo }),
    ...(row.referredSpecialisation === null ? {} : { referredSpecialisation: row.referredSpecialisation }),
  };
}

/** `GET /api/v1/encounters` — the clinic queue, optional `?patient=` filter. */
export function listEncounters(query: EncountersQuery): Promise<EncounterWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findEncounters(tx, { facilityId, ...patientScope(query.patient) });
      // Stable sort: `scheduledAt DESC` from the repository is preserved within
      // each open/closed rank group, so the order is the page's exact order.
      return rows.map(toEncounterWire).sort((a, b) => openRank(a.state) - openRank(b.state));
    },
    { facilityId },
  );
}