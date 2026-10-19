/**
 * Imaging — wire schemas.
 *
 * The §1.2 imaging read surface (`GET /imaging-requests`, `?patient=`)
 * declares the imaging block of `hms-frontend/lib/types.ts` (`ImagingRequest`)
 * mapped onto `imaging_requests` + its implicit m2m `attachments`. Deliberate
 * divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - **Wire `id` is the `imagingRequestId` business id**
 *     (`SCYY/MM/DD/NNNN` — the date-embedded §1.6 pattern), not the row UUID.
 *   - **`ImagingState` keeps the lowercase r in `"Open request"`** — the
 *     contract's union, byte-for-byte, and the registry's `IMAGING_STATES`
 *     matches it exactly. The lab block's `"Open Request"` is a *different*
 *     value; the two are never unified.
 *   - **`attachments` are the m2m's `fileName`s** (§1.5 gap 16: the contract
 *     type was `string[]` of filenames; the schema modelled real storage
 *     metadata). Soft-deleted attachments (`deletedAt`) never surface. Omitted
 *     when empty.
 *   - Every optional (`?:`) contract field — `capturedAt`, `reportNotes`,
 *     `attachments`, `approvedAt`, `rejectedReason` — is omitted when absent,
 *     never sent as `null`.
 *
 * There is no `?state=`: the imaging page filters its tabs client-side
 * against the full list, so a server-side pill would be a second, divergent
 * filter.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`, nothing else. `.strip()` keeps the
 * wire tolerant of unknown query parameters — a browser link or a future
 * frontend version may send a key this server does not know yet, and
 * rejecting the request for it would turn a harmless addition into an outage.
 */
export const imagingRequestsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type ImagingRequestsQuery = z.infer<typeof imagingRequestsQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

/**
 * The contract's `ImagingState` union, verbatim — ⚠️ lowercase r in
 * `"Open request"`. Matches `IMAGING_STATES` in
 * `shared/status-registry.ts` exactly. The registry's *transition* map is
 * wider (it allows `"Cancelled"`, which no wire union member carries) — a
 * recorded divergence; this surface only reports stored rows.
 */
export type ImagingStateWire = "Open request" | "Captured" | "Awaiting" | "Approved" | "Rejected";

/** The contract's `orderedVia` union for the imaging block. */
export type ImagingOrderedViaWire = "Imaging module" | "Chart/SOAP" | "Patient profile";

export interface ImagingRequestWire {
  /** The `SCYY/MM/DD/NNNN` business id, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  investigation: string;
  businessUnit: string;
  orderedVia: ImagingOrderedViaWire;
  requestedAt: string;
  state: ImagingStateWire;
  /** Scanned but not yet reported — can no longer be cancelled. */
  capturedAt?: string;
  reportNotes?: string;
  /** The m2m's `fileName`s; omitted when the request carries none. */
  attachments?: string[];
  approvedAt?: string;
  rejectedReason?: string;
}

export const createImagingRequestSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  investigation: z.string().trim().min(1).max(200),
  businessUnit: z.string().trim().default("Radiology Department"),
  orderedVia: z.enum(["Imaging module", "Chart/SOAP", "Patient profile"]).default("Patient profile"),
  clinicalNotes: z.string().trim().optional(),
});
export type CreateImagingRequestInput = z.infer<typeof createImagingRequestSchema>;
