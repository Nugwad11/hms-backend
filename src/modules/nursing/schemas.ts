/**
 * Nursing — wire schemas.
 *
 * The five §1.2 nursing read surfaces share one query schema and declare the
 * nursing block of `hms-frontend/lib/types.ts` (`VitalReading`, `ClinicalTask`,
 * `MarEntry`, `FluidEntry`, `SpecialEvent`) mapped onto `vital_readings`,
 * `clinical_tasks`, `mar_entries`, `fluid_entries` and `special_events`.
 * Deliberate divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - **`patientName` rides on every clinical list** (§1.2: "Embedded as
 *     `patientName` on every clinical list response"). Four contract types
 *     carry `patientEmrId` without it, and `FluidEntry` carries neither — the
 *     pair is required on vitals / tasks / MAR / fluids regardless, and on a
 *     special event only where a patient exists (a ward-level event belongs to
 *     no single patient, so both drop out).
 *   - **`VitalReading.ews` is additive.** ADR-013: "The client receives
 *     `ews: { score, level, label }` and renders it" — computed on read in
 *     `service.ts` from `domain/ews.ts`, never persisted. `lib/types.ts`
 *     predates the decision and has no field for it; it is the same category
 *     of deliberate addition as `patientName`.
 *   - **Nullable columns the contract types non-null stay `string | null`:**
 *     `recordedBy` on vitals and fluids (`recordedByName String?`), `strength`
 *     on MAR (`strength String?`). The mock's seeds always populated them; a
 *     real row can predate the capture or record no name.
 *   - Every optional (`?:`) contract field — `lastReading`, `doseGiven`,
 *     `comment`, `patientEmrId` / `patientName` on events — is omitted when
 *     absent, never sent as `null`.
 *
 * `?patient=` accepts either a patient EMR id (`EMR/YY/MM/NNNN`) or a patient
 * UUID — ADR-004's "accept either on input". The frontend always sends the EMR
 * id; the UUID path exists for internal callers. There is no `?status=`: the
 * profile tabs and the clinical-tasks page filter their lists client-side, so
 * re-implementing their pills server-side would be a second, divergent filter.
 */
import { z } from "zod";

import type { EwsBand } from "./domain/ews.js";
import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * The shared list query for all five routes: optional `?patient=`, nothing
 * else. `.strip()` keeps the wire tolerant of unknown query parameters — a
 * browser link or a future frontend version may send a key this server does
 * not know yet, and rejecting the request for it would turn a harmless
 * addition into an outage.
 */
export const nursingListQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type NursingListQuery = z.infer<typeof nursingListQuerySchema>;

export const clinicalTaskIdParam = z.object({
  id: z.string().min(1),
});

/* ------------------------------------------------------------- wire shapes */

/** `avpu` from `lib/types.ts` — a CHECK-constrained `String` column. */
export type AvpuWire = "A" | "V" | "P" | "U";

/** `ClinicalTask.category` — the 8 registry-guarded categories. */
export type ClinicalTaskCategoryWire =
  | "Temperature"
  | "Blood pressure"
  | "Pulse"
  | "Respiratory rate"
  | "Oxygen saturation"
  | "Weight"
  | "Fluid balance"
  | "Medication";

/** `ClinicalTask.status` — CHECK-constrained. */
export type ClinicalTaskStatusWire = "Due" | "Overdue" | "Completed";

/** `MarEntry.status` — CHECK-constrained. */
export type MarStatusWire = "Due" | "Administered" | "Not administered";

/** `FluidEntry.direction` — CHECK-constrained. */
export type FluidDirectionWire = "Input" | "Output";

export interface VitalReadingWire {
  /** The row's UUID — `vital_readings` has no business-id column (§1.6). */
  id: string;
  patientEmrId: string;
  /** §1.2's embed — additive beyond the contract type, which lacks it. */
  patientName: string;
  recordedAt: string;
  /** The `recordedByName` snapshot; nullable in the schema, hence here. */
  recordedBy: string | null;
  respiratoryRate: number;
  oxygenSaturation: number;
  /** Celsius. */
  temperature: number;
  systolic: number;
  diastolic: number;
  pulse: number;
  avpu: AvpuWire;
  /** ADR-013: derived from the reading above on read, never stored. */
  ews: EwsBand;
}

export interface ClinicalTaskWire {
  /** The row's UUID — no business-id column (§1.6). */
  id: string;
  patientEmrId: string;
  /** §1.2's embed — additive beyond the contract type, which lacks it. */
  patientName: string;
  category: ClinicalTaskCategoryWire;
  /** Number of times the task should be executed in its cycle. */
  taskCount: number;
  /** Human-readable interval, e.g. "4 hourly". */
  interval: string;
  /** The `startsAt` column — the contract calls it `startTime`. */
  startTime: string;
  completedCount: number;
  /** Denormalised last result; absent until one reading exists. */
  lastReading?: string;
  status: ClinicalTaskStatusWire;
}

export interface MarEntryWire {
  /** The row's UUID — no business-id column (§1.6). */
  id: string;
  patientEmrId: string;
  /** §1.2's embed — additive beyond the contract type, which lacks it. */
  patientName: string;
  drug: string;
  /** Nullable in the schema; the contract's mock always populated it. */
  strength: string | null;
  frequency: string;
  route: string;
  dueAt: string;
  status: MarStatusWire;
  doseGiven?: string;
  comment?: string;
  /** "as needed" — paired with `timesGiven` rather than a fixed schedule. */
  prn: boolean;
  timesGiven: number;
}

export interface FluidEntryWire {
  /** The row's UUID — no business-id column (§1.6). */
  id: string;
  /** §1.2's embed — the contract's `FluidEntry` carries neither field. */
  patientEmrId: string;
  patientName: string;
  direction: FluidDirectionWire;
  route: string;
  volumeMl: number;
  recordedAt: string;
  /** The `recordedByName` snapshot; nullable in the schema, hence here. */
  recordedBy: string | null;
}

export interface SpecialEventWire {
  /** The row's UUID — no business-id column (§1.6). */
  id: string;
  /** Absent on a ward-level event that belongs to no single patient. */
  patientEmrId?: string;
  /** §1.2's embed; present exactly when `patientEmrId` is. */
  patientName?: string;
  title: string;
  details: string;
  at: string;
  /** `recordedByName` is a non-null column — every event names its author. */
  recordedBy: string;
}

export const createClinicalTaskSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  category: z.enum([
    "Temperature",
    "Blood pressure",
    "Pulse",
    "Respiratory rate",
    "Oxygen saturation",
    "Weight",
    "Fluid balance",
    "Medication",
  ]),
  taskCount: z.coerce.number().int().min(1).default(4),
  interval: z.string().trim().min(1).default("4 hourly"),
  intervalMinutes: z.coerce.number().int().min(1).default(240),
  startsAt: z.coerce.date().optional(),
  status: z.enum(["Due", "Overdue", "Completed"]).default("Due"),
});
export type CreateClinicalTaskInput = z.infer<typeof createClinicalTaskSchema>;

export const updateClinicalTaskSchema = z.object({
  status: z.enum(["Due", "Overdue", "Completed"]).optional(),
  completedCount: z.coerce.number().int().min(0).optional(),
  incrementCompleted: z.boolean().optional(),
  lastReading: z.string().trim().optional(),
});
export type UpdateClinicalTaskInput = z.infer<typeof updateClinicalTaskSchema>;

export const createSpecialEventSchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().min(1),
  at: z.coerce.date().optional(),
});
export type CreateSpecialEventInput = z.infer<typeof createSpecialEventSchema>;

export const createMarEntrySchema = z.object({
  patient: z.union([patientEmrIdSchema, z.uuid()]),
  drug: z.string().trim().min(1).max(200),
  strength: z.string().trim().optional(),
  frequency: z.string().trim().min(1).default("TDS"),
  route: z.string().trim().min(1).default("Oral"),
  dueAt: z.coerce.date().optional(),
  status: z.enum(["Due", "Administered", "Not administered"]).default("Due"),
  doseGiven: z.string().trim().optional(),
  comment: z.string().trim().optional(),
  prn: z.boolean().default(false),
  timesGiven: z.coerce.number().int().min(0).default(0),
});
export type CreateMarEntryInput = z.infer<typeof createMarEntrySchema>;
