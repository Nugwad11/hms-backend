/**
 * Laboratory — wire schemas.
 *
 * The §1.2 laboratory read surface (`GET /lab-requests`, `?patient=`) declares
 * the lab block of `hms-frontend/lib/types.ts` (`LabRequest`, `LabResult`)
 * mapped onto `lab_requests` + `lab_results`. Deliberate divergences,
 * recorded in `BUILD_STATUS.md`:
 *
 *   - **Wire `id` is the `labRequestId` business id** (`LAB/YY/MM/NNNN`,
 *     §1.6) — the row's UUID has no wire home, same rule as `APT/…` /
 *     `ENC/…` / `ADM/…`.
 *   - **`LabState` keeps the capital R in `"Open Request"`** — the contract's
 *     union, byte-for-byte, and the registry's `LAB_STATES` matches it
 *     exactly. The imaging block's `"Open request"` is a *different* value;
 *     the two are never unified.
 *   - **`specimen.takenBy` falls back to the raw id when the taker id
 *     dangles.** `specimenTakenById` has no Prisma relation, so the name is
 *     resolved through one batched `users` read (inpatient's consultant
 *     pattern). A dangling id keeps the collection timestamp on the wire and
 *     reports the id it could not resolve, rather than hiding the collection
 *     entirely; a collection with *no* taker id drops the bundle, because
 *     `takenBy` is a required member of the contract's object.
 *   - Every optional (`?:`) contract field — `panel`, `specimen`,
 *     `receivedAt`, `result`, `approvedAt`, `rejectedReason` — is omitted when
 *     absent, never sent as `null`.
 *
 * There is no `?state=`: the lab page filters its tabs client-side against
 * the full list, so a server-side pill would be a second, divergent filter.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`, nothing else. `.strip()` keeps the
 * wire tolerant of unknown query parameters — a browser link or a future
 * frontend version may send a key this server does not know yet, and
 * rejecting the request for it would turn a harmless addition into an outage.
 */
export const labRequestsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type LabRequestsQuery = z.infer<typeof labRequestsQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

/**
 * The contract's `LabState` union, verbatim — ⚠️ `"Open Request"` carries a
 * capital R. Matches `LAB_STATES` in `shared/status-registry.ts` exactly.
 */
export type LabStateWire =
  | "Open Request"
  | "Specimen taken"
  | "Received"
  | "Result filled"
  | "Awaiting approval"
  | "Approved"
  | "Rejected"
  | "Cancelled";

/** `lab_priority` — matches `LAB_PRIORITIES`. */
export type LabPriorityWire = "Routine" | "Urgent" | "STAT";

/** The contract's `orderedVia` union for the lab block. */
export type LabOrderedViaWire = "Laboratory module" | "Chart/SOAP" | "Patient profile";

/** `lab_result_flag` — "abnormal high or abnormal low" (Lab tests). */
export type LabResultFlagWire = "Abnormal High" | "Abnormal Low" | "Normal";

export interface LabResultWire {
  test: string;
  /** `valueText`, else `valueNumeric` rendered as text; `""` when neither. */
  value: string;
  /** The nullable `unit` column rendered `""` — the contract types it `string`. */
  unit: string;
  /** The nullable `referenceRange` column rendered `""`, stored verbatim. */
  referenceRange: string;
  /** Omitted when the lab recorded no flag — `?:` means absent, not null. */
  flag?: LabResultFlagWire;
}

export interface LabRequestWire {
  /** The `LAB/YY/MM/NNNN` business id, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  testName: string;
  /** The `panelName` column; omitted when the request was not a panel member. */
  panel?: string;
  businessUnit: string;
  orderedVia: LabOrderedViaWire;
  requestedAt: string;
  state: LabStateWire;
  priority: LabPriorityWire;
  /** Specimen collection is compulsory (Lab tests, p2) — see file header. */
  specimen?: { takenAt: string; takenBy: string };
  /** The `specimenReceivedAt` column — the contract calls it `receivedAt`. */
  receivedAt?: string;
  /** Non-voided `lab_results`, in catalogue order; omitted when empty. */
  result?: LabResultWire[];
  approvedAt?: string;
  rejectedReason?: string;
}

export const createLabRequestSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  testName: z.string().trim().min(1).max(200),
  panel: z.string().trim().optional(),
  priority: z.enum(["Routine", "Urgent", "STAT"]).default("Routine"),
  businessUnit: z.string().trim().default("Central Laboratory"),
  orderedVia: z.enum(["Laboratory module", "Chart/SOAP", "Patient profile"]).default("Patient profile"),
  clinicalNotes: z.string().trim().optional(),
});
export type CreateLabRequestInput = z.infer<typeof createLabRequestSchema>;
