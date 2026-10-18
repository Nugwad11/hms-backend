/**
 * Inpatient — wire schemas.
 *
 * The wire `Ward` / `Bed` / `Admission` shapes are the frontend contract
 * (`hms-frontend/lib/types.ts`, the inpatient block) mapped onto the `wards`,
 * `beds` and `admissions` tables. Deliberate divergences, recorded in
 * `BUILD_STATUS.md`:
 *
 *   - **`Ward` carries no `id`.** The contract type is exactly `{ name, beds }`,
 *     so the row's UUID and its `code` (`MW`) stay server-side.
 *   - **`Bed.id` is the row's UUID, not the `MW-01` label.** `beds` has no
 *     business-id column (§1.6's "Bed label" row describes `label`, which the
 *     wire still carries unchanged). The mock used the label as `id` because a
 *     mock has nothing else to use; the UUID is stable forever, and
 *     `Admission.bedId` carries the same UUID so both sides of that join agree.
 *   - **`Bed.ewsScore` is not on this wire.** The schema deliberately stores no
 *     EWS (§1.6 gap 5: *derive on read*), and the bed board derives the band
 *     client-side from the patient's latest vitals — nothing renders the field.
 *     Server-side derivation lands with the vitals read surface (ADR-013).
 *   - Nullable-in-DB fields the contract types non-null stay `string | null`
 *     only where the contract says so; every optional (`?:`) contract field is
 *     omitted when absent, never sent as `null`.
 *
 * `?patient=` accepts either a patient EMR id (`EMR/YY/MM/NNNN`) or a patient
 * UUID — ADR-004's "accept either on input". The frontend always sends the EMR
 * id; the UUID path exists for internal callers.
 */
import { z } from "zod";
import { patientEmrIdSchema } from "../patients/schemas.js";

/**
 * `GET /beds?patient=…` — optional. Without it the route answers `allBeds()`
 * (every active bed); with it, the one bed that patient currently occupies
 * (`bedFor()`). `.strip()` keeps the wire tolerant of unknown query parameters.
 */
export const bedsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
  })
  .strip();

export type BedsQuery = z.infer<typeof bedsQuerySchema>;

/**
 * `GET /admissions?patient=&inbound=` — §1.2 maps `admissionsFor()` to
 * `?patient=` and `inboundPatients` to `?inbound=true`.
 *
 * `inbound` arrives as the string `"true"` / `"false"`, so it is parsed as those
 * two literals rather than through `z.coerce.boolean()`: `Boolean("false")` is
 * `true`, which would have made `?inbound=false` select the very rows the caller
 * asked to exclude.
 *
 * The preprocess also makes the schema **idempotent**, which `validate` forces:
 * the middleware swaps its parsed output into `req.query` before the handler
 * re-parses (the documented `ValidatedRequest` pattern), so the second pass
 * sees a boolean, not a string. Without the pass-through, every `?inbound=true`
 * request would 422 in the handler after the middleware had already accepted it.
 */
export const admissionsQuerySchema = z
  .object({
    patient: z.union([patientEmrIdSchema, z.uuid()]).optional(),
    inbound: z
      .preprocess(
        (value) => (value === "true" ? true : value === "false" ? false : value),
        z.boolean(),
      )
      .optional(),
  })
  .strip();

export type AdmissionsQuery = z.infer<typeof admissionsQuerySchema>;

/** `POST /admissions` — admit a patient directly into an available bed. */
export const createAdmissionSchema = z
  .object({
    patientEmrId: patientEmrIdSchema,
    bedId: z.uuid(),
    diagnosis: z.string().trim().max(500).optional(),
    referringDoctorName: z.string().trim().max(120).optional(),
  })
  .strict();

export type CreateAdmissionInput = z.infer<typeof createAdmissionSchema>;

/* ------------------------------------------------------------- wire shapes */

/** `BedStatus` from `lib/types.ts` — a CHECK-constrained `String` column. */
export type BedStatusWire = "Occupied" | "Available" | "Cleaning" | "Reserved";

/** `DischargeType` from `lib/types.ts` — also CHECK-constrained. */
export type DischargeWire = "Normal discharge" | "Refer to another facility" | "Deceased";

export interface BedWire {
  /** The bed row's UUID — `beds` has no business-id column (see header). */
  id: string;
  /** The owning ward's name; the board groups and titles by it. */
  ward: string;
  label: string;
  status: BedStatusWire;
  /** The occupant's EMR id. Absent on a bed nobody occupies. */
  patientEmrId?: string;
  /**
   * When the occupant's daily bed charge began (Inpatient Care p4: the charge
   * starts at assignment), ISO-8601. Absent on a bed nobody occupies.
   */
  admittedAt?: string;
  /** Display name of the occupant admission's consultant. */
  consultant?: string;
}

export interface WardWire {
  /** The contract's `Ward` type carries no id — name only, as the mock does. */
  name: string;
  beds: BedWire[];
}

export interface AdmissionWire {
  /** The `ADM/YY/MM/NNNN` business id, not the row's UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  requestedAt: string;
  /** `admittedAt` set — derived, never stored (see the schema's comment). */
  admitted: boolean;
  /** Admitted with no bed assigned yet (Inpatient Care p4). */
  inbound: boolean;
  /** The bed row's UUID. Absent until a bed is assigned. */
  bedId?: string;
  /** Display name of the admission's consultant. */
  consultant?: string;
  discharge?: DischargeWire;
  dischargedAt?: string;
}

/* -------------------------------------------------- ward & bed management */

export const wardIdParam = z.object({ id: z.uuid() }).strict();
export const bedIdParam = z.object({ id: z.uuid() }).strict();
export const admissionIdParam = z.object({ id: z.string().min(1) }).strict();

export const createWardSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    code: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9_-]+$/, "must be alphanumeric with dashes or underscores"),
    clinicId: z.uuid().nullable().optional(),
    departmentId: z.uuid().nullable().optional(),
    consultantId: z.uuid().nullable().optional(),
    dailyCharge: z.coerce.number().min(0).max(100_000_000).default(0),
    active: z.boolean().default(true),
    sortOrder: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export type CreateWardInput = z.infer<typeof createWardSchema>;

export const updateWardSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    code: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[A-Za-z0-9_-]+$/, "must be alphanumeric with dashes or underscores")
      .optional(),
    clinicId: z.uuid().nullable().optional(),
    departmentId: z.uuid().nullable().optional(),
    consultantId: z.uuid().nullable().optional(),
    dailyCharge: z.coerce.number().min(0).max(100_000_000).optional(),
    active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateWardInput = z.infer<typeof updateWardSchema>;

export const createBedSchema = z
  .object({
    wardId: z.uuid(),
    label: z.string().trim().min(1).max(32),
    dailyCharge: z.coerce.number().min(0).max(100_000_000).optional(),
    status: z.enum(["Available", "Occupied", "Cleaning", "Reserved"]).default("Available"),
    notes: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().default(true),
    sortOrder: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export type CreateBedInput = z.infer<typeof createBedSchema>;

export const updateBedSchema = z
  .object({
    label: z.string().trim().min(1).max(32).optional(),
    dailyCharge: z.coerce.number().min(0).max(100_000_000).optional(),
    status: z.enum(["Available", "Occupied", "Cleaning", "Reserved"]).optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateBedInput = z.infer<typeof updateBedSchema>;

export const dischargeAdmissionSchema = z
  .object({
    dischargeType: z
      .enum(["Normal discharge", "Refer to another facility", "Deceased"])
      .default("Normal discharge"),
    dischargeSummary: z.string().trim().max(2000).nullable().optional(),
    dischargedToFacilityName: z.string().trim().max(120).nullable().optional(),
    nextBedStatus: z.enum(["Available", "Cleaning"]).default("Cleaning"),
  })
  .strict();

export type DischargeAdmissionInput = z.infer<typeof dischargeAdmissionSchema>;

export const dischargeAdmissionWithIdSchema = dischargeAdmissionSchema
  .extend({
    admissionId: z.string().trim().min(1),
  })
  .strict();

export type DischargeAdmissionWithIdInput = z.infer<typeof dischargeAdmissionWithIdSchema>;

export interface DetailedWardWire {
  id: string;
  name: string;
  code: string;
  clinicId: string | null;
  departmentId: string | null;
  departmentName: string | null;
  consultantId: string | null;
  consultantName: string | null;
  dailyCharge: number;
  active: boolean;
  sortOrder: number;
  bedCount: number;
  occupiedCount: number;
  availableCount: number;
  cleaningCount: number;
  reservedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DetailedBedWire {
  id: string;
  wardId: string;
  wardName: string;
  wardCode: string;
  label: string;
  status: BedStatusWire;
  dailyCharge: number;
  notes: string | null;
  active: boolean;
  sortOrder: number;
  patientEmrId?: string;
  patientName?: string;
  patientId?: string;
  admissionId?: string;
  diagnosis?: string | null;
  admittedAt?: string;
  consultant?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WardDetailWire extends DetailedWardWire {
  beds: DetailedBedWire[];
}

