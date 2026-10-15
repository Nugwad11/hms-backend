/**
 * Encounters — wire schemas.
 *
 * The wire `Encounter` shape is the frontend contract (`hms-frontend/lib/types.ts`),
 * mapped to the `encounters` table and its three relations (`patient`, `clinic`,
 * `clinician`). Deliberate divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - `clinic` and `clinician` are `string | null` here, as in appointments:
 *     their source columns (`clinicId`, `clinicianId`) are nullable and a row can
 *     predate staff/clinic assignment. The mock contract types them non-null
 *     because its seed always populated them.
 *   - `currentStep` is **omitted until the chart has begun.** The database column
 *     defaults to `1` for every row, but the contract's mock only carries
 *     `currentStep` on `Checked in` / `In progress` encounters — a scheduled or
 *     completed chart has no "current" step to show. Sending the column verbatim
 *     would report step 1 for a chart nobody started.
 *   - `startedAt` / `concludedAt` / `primaryDiagnosis` / `referredTo` /
 *     `referredSpecialisation` are omitted when absent, never `null` — matching
 *     the contract's optional (`?:`) fields.
 *
 * `?patient=` accepts either a patient EMR id (`EMR/YY/MM/NNNN`) or a patient
 * UUID — ADR-004's "accept either on input". The frontend always sends the EMR
 * id; the UUID path exists for internal callers.
 */
import { z } from "zod";
import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * List query — `?patient=` is the only filter §1.2 maps (`encountersFor()`).
 * The report page filters `?state=` itself against the full list, so the API
 * does not re-implement the client's own filter pills. `.strip()` keeps the
 * wire tolerant of unknown query parameters.
 */
export const encountersQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type EncountersQuery = z.infer<typeof encountersQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

export type EncounterWireType = "Regular visit" | "Follow up visit" | "Investigation review";

/** The three encounter types the manual lists — the wire union, as values. */
export const ENCOUNTER_TYPES = [
  "Regular visit",
  "Follow up visit",
  "Investigation review",
] as const satisfies readonly EncounterWireType[];

/**
 * `POST /api/v1/encounters` — open a new encounter for a patient.
 *
 * `patient` accepts either a patient EMR id or a patient UUID (ADR-004's
 * "accept either on input", the same union the list's `?patient=` uses). `clinic`
 * likewise accepts a clinic UUID or a clinic name — the `/clinics` read exposes
 * names, not ids, so a client that only has names can still address a clinic.
 * Both `clinic` and `clinicianId` are optional: an encounter can be opened
 * before the room and practitioner are fixed, and the columns are nullable.
 *
 * `scheduledAt` defaults to "now" in the service. The created encounter lands in
 * `Scheduled`; the dedicated `POST /:id/start` transition (guide 10.4) moves it
 * to `In progress` when charting begins.
 */
export const createEncounterSchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]),
    encounterType: z.enum(ENCOUNTER_TYPES),
    clinic: z.union([z.uuid(), z.string().trim().min(1).max(200)]).optional(),
    clinicianId: z.uuid().optional(),
    scheduledAt: z.coerce.date().optional(),
  })
  .strict();

export type CreateEncounterInput = z.infer<typeof createEncounterSchema>;

export type EncounterWireState =
  | "Scheduled"
  | "Checked in"
  | "In progress"
  | "Completed"
  | "Cancelled";

export type EncounterReferredTo = "Within this Facility" | "To Another Facility";

export interface EncounterWire {
  /** The `ENC/YY/MM/NNNN` business id, not the row's UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  clinic: string | null;
  clinician: string | null;
  type: EncounterWireType;
  state: EncounterWireState;
  scheduledAt: string;
  startedAt?: string;
  concludedAt?: string;
  /** 1..11 — present only while the 11-step chart is underway. */
  currentStep?: number;
  signedOff: boolean;
  primaryDiagnosis?: string;
  referredTo?: EncounterReferredTo;
  referredSpecialisation?: string;
}