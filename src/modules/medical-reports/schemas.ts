/**
 * Medical reports — wire schemas.
 *
 * The §1.2 medical-reports read surface (`GET /api/v1/medical-reports`) maps the
 * frontend contract's `MedicalReport` (`hms-frontend/lib/types.ts`) onto
 * `medical_reports` + its child `medical_report_notes`. Deliberate divergences,
 * recorded in `BUILD_STATUS.md`:
 *
 *   - **Wire `id` is the `reportId` business id** (`MR/YY/MM/NNNN`, §1.6), not
 *     the row UUID — the same rule as appointments' `APT/…` and laboratory's
 *     `LAB/…`.
 *   - **`referralCompany` is the related company's `name`**, resolved through
 *     the `referralCompany` relation; omitted when the report names no company.
 *     The free-text `referredBy` column is a separate field and is passed
 *     through untouched.
 *   - **A note's `id` is the row UUID**, not the mock's `MRN-1` placeholder
 *     (there is no note business-id series).
 *   - **`requestedAt` is a timestamp** (`@db.Timestamptz`), serialised ISO-8601;
 *     unlike antenatal's `lmp`/`edd` it is an instant, not a calendar date.
 *   - Every optional (`?:`) contract field — `requestNote`, `referredBy`,
 *     `referralCompany`, `notes` — is omitted when absent, never sent as `null`.
 *
 * There is no `?state=`: the medical-reports page filters its tabs
 * client-side against the full list, so a server-side pill would be a second,
 * divergent filter.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`. `.strip()` keeps the wire tolerant of
 * unknown query parameters — a browser link or a future frontend version may
 * send a key this server does not know yet, and rejecting the request for it
 * would turn a harmless addition into an outage.
 */
export const medicalReportsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type MedicalReportsQuery = z.infer<typeof medicalReportsQuerySchema>;

export const createMedicalReportSchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]),
    businessCentre: z.string().trim().min(1).max(200),
    medicalExam: z.string().trim().min(1).max(200),
    requestNote: z.string().trim().max(2000).optional(),
    referredBy: z.string().trim().max(200).optional(),
  })
  .strict();

export type CreateMedicalReportInput = z.infer<typeof createMedicalReportSchema>;

/* ------------------------------------------------------------- wire shapes */

/** The contract's `state` union, verbatim. */
export type MedicalReportStateWire = "Open" | "Approved" | "Cancelled";

/** A child note as the contract's `notes[]` member: row UUID + body + instant. */
export interface MedicalReportNoteWire {
  /** The row UUID — `medical_report_notes` has no business id. */
  id: string;
  body: string;
  /** ISO-8601 timestamp. */
  at: string;
}

export interface MedicalReportWire {
  /** The `MR/YY/MM/NNNN` business id, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  businessCentre: string;
  medicalExam: string;
  requestNote?: string;
  referredBy?: string;
  /** The related referral company's name; omitted when none is named. */
  referralCompany?: string;
  state: "Open" | "Approved" | "Cancelled";
  /** Notes in the order they were added; omitted when the report has none. */
  notes?: { id: string; body: string; at: string }[];
  requestedAt: string;
}