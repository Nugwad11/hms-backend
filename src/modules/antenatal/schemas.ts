/**
 * Antenatal — wire schemas.
 *
 * The §1.2 antenatal read surface (`GET /api/v1/antenatal`) maps the frontend
 * contract's `AntenatalEnrollment` (`hms-frontend/lib/types.ts`) onto the
 * `antenatal_enrollments` table. Deliberate divergences, recorded in
 * `BUILD_STATUS.md`:
 *
 *   - **There is no wire `id`.** The contract has no identity field; the row
 *     UUID and the patient relation are internal. The list is keyed by
 *     `patientEmrId`, which is unique per facility (`patientId @unique`).
 *   - **`obstetrician` is the denormalised `obstetricianName`** column, not a
 *     resolved `User` — the manual records the display string on the
 *     enrollment, and the column exists for exactly this reason.
 *   - **`lmp` / `edd` are date-only** (`@db.Date`) and serialise `YYYY-MM-DD`,
 *     never a full ISO timestamp — sending midnight as an instant would let a
 *     timezone shift the day.
 *   - Every optional (`?:`) contract field — `complicationNote`,
 *     `fatherBloodGroup`, `gravida`, `para`, `miscarriages`, `packagePlan` and
 *     `lmp` — is omitted when absent, never sent as `null`.
 *
 * There is no `?state=`: the antenatal page filters its worklist client-side,
 * so a server-side pill would be a second, divergent filter.
 */
import { z } from "zod";

import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The list query: optional `?patient=`. `.strip()` keeps the wire tolerant of
 * unknown query parameters — a browser link or a future frontend version may
 * send a key this server does not know yet, and rejecting the request for it
 * would turn a harmless addition into an outage.
 */
export const antenatalQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type AntenatalQuery = z.infer<typeof antenatalQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

/** The contract's `reason` union, verbatim. */
export type AntenatalReasonWire = "Routine" | "Complication";

/** The contract's `lmpSource` union, verbatim. */
export type LmpSourceWire = "Patient" | "Scan" | "Unknown";

export interface AntenatalVisitWire {
  visitNumber: number;
  week: number;
  title: string;
  description: string;
  scheduledDate: string;
  appointmentId: string;
  status: "Scheduled" | "Completed" | "Missed";
}

export interface AntenatalEnrollmentWire {
  patientEmrId: string;
  patientName: string;
  bookedAt: string;
  reason: AntenatalReasonWire;
  /** Only meaningful for a "Complication" booking — omitted otherwise. */
  complicationNote?: string;
  /** The recorded display name, not a resolved user. */
  obstetrician: string;
  /** Date-only (`YYYY-MM-DD`); omitted when the LMP is unknown. */
  lmp?: string;
  lmpSource: LmpSourceWire;
  /** Date-only (`YYYY-MM-DD`). */
  edd: string;
  fatherName: string;
  fatherPhone: string;
  fatherBloodGroup?: string;
  gravida?: number;
  para?: number;
  miscarriages?: number;
  packagePlan?: string;
  visits?: AntenatalVisitWire[];
}

export const createAntenatalEnrollmentSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  reason: z.enum(["Routine", "Complication"]).default("Routine"),
  complicationNote: z.string().trim().optional(),
  obstetrician: z.string().trim().min(1).default("Dr. Consultant"),
  lmp: z.string().trim().optional(),
  lmpSource: z.enum(["Patient", "Scan", "Unknown"]).default("Patient"),
  edd: z.string().trim().optional(),
  fatherName: z.string().trim().default("Not specified"),
  fatherPhone: z.string().trim().default("—"),
  fatherBloodGroup: z.string().trim().optional(),
  gravida: z.coerce.number().int().min(0).optional(),
  para: z.coerce.number().int().min(0).optional(),
  miscarriages: z.coerce.number().int().min(0).optional(),
  packagePlan: z.string().trim().optional(),
  scheduleVisits: z.boolean().default(true),
});
export type CreateAntenatalEnrollmentInput = z.infer<typeof createAntenatalEnrollmentSchema>;