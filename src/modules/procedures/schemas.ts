/**
 * Procedures — wire schemas.
 *
 * The §1.2 procedure read surface (`GET /procedures`, `?patient=`) declares the
 * procedure block of `hms-frontend/lib/types.ts` (`ProcedureRequest`,
 * `ProcedureResource`, `ProcedureNote`) mapped onto `procedure_requests` + its
 * four nested child tables. Deliberate divergences, recorded in
 * `BUILD_STATUS.md`:
 *
 *   - **Wire `id` is the `procedureId` business id** (`RQYY/MM/NNNN`, the
 *     §1.6 series that drops the slash after the prefix), not the row UUID.
 *   - **`note.id` is the row UUID.** `procedure_notes` has no business-id
 *     column and §1.6 lists no format for one, so the mock's `PN-1` label has
 *     nothing to map from — the same rule as prescription lines.
 *   - **`ProcedureNote.type` is `noteType` on the wire.** The column is named
 *     `noteType`; the contract calls it `type`.
 *   - **`consumables[].name` is the `item` column.** The contract's inline line
 *     types `{ name, quantity }`; the schema column is `item`.
 *   - **`medicationsUsed` is composed from `ProcedureMedication`.**
 *     `procedure_medications` stores `drug` / `dose` / `route` separately, but
 *     the contract types the list as display strings, so each row renders
 *     `[drug, dose, route].filter(Boolean).join(" ")`.
 *   - **`equipment` has no wire home.** `lib/types.ts` carries
 *     `equipment?: string[]`, but `procedure_requests` has **no equipment
 *     column and no equipment relation** — there is nothing to read, so the
 *     field is deliberately absent rather than invented.
 *   - Every optional (`?:`) contract field — `category`, `primaryDiagnosis`,
 *     `requestNote`, `referredBy`, `resources`, `consumables`,
 *     `medicationsUsed`, `notes`, `attachments` — is omitted when absent,
 *     never sent as `null`.
 *
 * There is no `?state=`: the procedure page filters its status pills
 * client-side against the full list, so a server-side pill would be a second,
 * divergent filter.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`, nothing else. `.strip()` keeps the
 * wire tolerant of unknown query parameters — a browser link or a future
 * frontend version may send a key this server does not know yet, and
 * rejecting the request for it would turn a harmless addition into an outage.
 */
export const proceduresQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type ProceduresQuery = z.infer<typeof proceduresQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

/**
 * The contract's `ProcedureStatus` union, verbatim. Matches
 * `PROCEDURE_STATUSES` in `shared/status-registry.ts` exactly.
 */
export type ProcedureStatusWire = "Open" | "Started" | "Concluded" | "Cancelled";

/** The contract's `billing` union, verbatim. Matches `BILLING_CHOICES`. */
export type ProcedureBillingWire = "Bill Now" | "Bill Later";

/** The contract's `orderedVia` union — matches `PROCEDURE_ORDERED_VIA`. */
export type ProcedureOrderedViaWire = "Procedure module" | "Patient profile";

/** The contract's `ProcedureNote.type` union — matches `PROCEDURE_NOTE_TYPES`. */
export type ProcedureNoteTypeWire = "Pre-procedure" | "Findings" | "Post-procedure";

/** The contract's `ProcedureResource` — the theatre team. */
export interface ProcedureResourceWire {
  role: string;
  staff: string;
}

/** The contract's inline consumable line — `name` is the `item` column. */
export interface ProcedureConsumableWire {
  name: string;
  quantity: number;
}

export interface ProcedureNoteWire {
  /** The row UUID — `procedure_notes` has no business id (see header). */
  id: string;
  specialty: string;
  /** The `noteType` column; the contract calls it `type`. */
  type: ProcedureNoteTypeWire;
  body: string;
  at: string;
}

export interface ProcedureRequestWire {
  /** The `RQYY/MM/NNNN` business id, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  location: string;
  businessUnit: string;
  category?: string;
  procedureName: string;
  primaryDiagnosis?: string;
  requestNote?: string;
  referredBy?: string;
  status: ProcedureStatusWire;
  billing: ProcedureBillingWire;
  orderedVia: ProcedureOrderedViaWire;
  requestedAt: string;
  /** The theatre team; omitted until one is recorded. */
  resources?: ProcedureResourceWire[];
  /** Consumables used; omitted until one is recorded. */
  consumables?: ProcedureConsumableWire[];
  /** `ProcedureMedication` rows composed to display strings; omitted when empty. */
  medicationsUsed?: string[];
  notes?: ProcedureNoteWire[];
  /** Live attachment filenames; omitted when the request carries none. */
  attachments?: string[];
}