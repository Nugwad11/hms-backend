/**
 * Patients — wire schemas.
 *
 * The response shapes are the `Patient` and `Allergen` types from the frontend
 * contract (`hms-frontend/lib/types.ts`), mapped to the CT `patients` /
 * `allergens` tables. Two deliberate divergences, both recorded in
 * `BUILD_STATUS.md`:
 *
 *   - `phone` / `email` are `string | null` here. The database columns are
 *     nullable; the mock contract's non-null strings reflect seed data that
 *     always captured them. Null on the wire means "not captured yet", which is
 *     what a real hospital's records contain.
 *   - `insurer` / `policyNumber` / `lastVisit` are omitted, not `null`, when the
 *     database value is absent — matching the contract's optional (`?:`) fields.
 *
 * The money fields (`outstandingBalance`, `creditLimit`) are stored as
 * `Decimal(18,2)` and serialised as JS numbers at the boundary — display values
 * only, per `shared/money.ts`; they are never arithmetised as numbers.
 */
import { z } from "zod";
import { PAGINATION } from "../../config/constants.js";

/**
 * An EMR id is `EMR/{YY}/{MM}/{NNNN}` — four segments. The URL therefore cannot
 * use `:emrId` (one path segment) and must use the `*emrId` wildcard; see
 * `patients.router.ts` and `scripts/probe-wildcard-routes.ts`.
 */
export const patientEmrIdSchema = z
  .string()
  .regex(/^EMR\/\d{2}\/\d{2}\/\d{4}$/, "expected an EMR id like EMR/16/05/0001");

/**
 * Params for `GET /patients/:emrId`.
 *
 * Express 5 (path-to-regexp v8) delivers a multi-segment wildcard to
 * `req.params` as an **array** of segments (`["EMR","16","05","0001"]`), not a
 * string. `z.preprocess` rejoins before the pattern is applied, so the rest of
 * the code sees the EMR id the client typed.
 */
export const patientParamsSchema = z
  .object({
    emrId: z.preprocess(
      (value) => (Array.isArray(value) ? value.join("/") : value),
      patientEmrIdSchema,
    ),
  })
  .strict();

/**
 * List query. Deliberately not `paginationQuerySchema`: that schema pipes the
 * `limit` default through `.optional()`, which widens the inferred output back
 * to `number | undefined` — the auth module hit the same trap and defines its
 * own `limit` with a plain `.default()`. `.strip()` keeps the wire tolerant of
 * unknown query parameters without silently inventing pagination ones.
 */
export const patientsListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
    cursor: z.string().optional(),
  })
  .strip();

export type PatientListQuery = z.infer<typeof patientsListQuerySchema>;
export type PatientParams = z.infer<typeof patientParamsSchema>;

/**
 * Search query. `q` is required — a search with no term is a 422, not the whole
 * registry. `.strip()` keeps the wire tolerant of unknown parameters, matching
 * `patientsListQuerySchema`.
 */
export const patientSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(80),
  })
  .strip();

export type PatientSearchQuery = z.infer<typeof patientSearchQuerySchema>;

/**
 * Payload for creating a new patient record.
 *
 * Core demographic fields are required; the extended set (address, kin, notes)
 * is optional so the same schema serves both the minimal quick-register flow
 * and the full registration modal.
 */
export const createPatientSchema = z
  .object({
    /* ── Required core ─────────────────────────────────────── */
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "dateOfBirth must be YYYY-MM-DD"),
    sex: z.enum(["Male", "Female"]),

    /* ── Optional core ─────────────────────────────────────── */
    middleName: z.string().trim().max(100).optional().nullable(),
    phone: z.string().trim().optional().nullable(),
    email: z.string().trim().email().optional().nullable().or(z.literal("")),
    bloodGroup: z.string().trim().optional().nullable(),

    /* ── Address ───────────────────────────────────────────── */
    address: z.string().trim().max(255).optional().nullable(),
    city: z.string().trim().max(100).optional().nullable(),
    state: z.string().trim().max(100).optional().nullable(),
    country: z.string().trim().max(2).optional().default("NG"),

    /* ── Extra demographics ─────────────────────────────────── */
    maritalStatus: z
      .enum(["Single", "Married", "Divorced", "Widowed", "Separated", "Other"])
      .optional()
      .nullable(),
    occupation: z.string().trim().max(100).optional().nullable(),
    nationality: z.string().trim().max(100).optional().nullable(),
    religion: z.string().trim().max(100).optional().nullable(),

    /* ── Next of kin ────────────────────────────────────────── */
    nextOfKinName: z.string().trim().max(150).optional().nullable(),
    nextOfKinPhone: z.string().trim().max(30).optional().nullable(),
    nextOfKinRelationship: z.string().trim().max(80).optional().nullable(),

    /* ── Billing ────────────────────────────────────────────── */
    billingProfile: z.enum(["Private", "Insurance"]).default("Private"),
    insurer: z.string().trim().optional().nullable(),
    policyNumber: z.string().trim().optional().nullable(),
    creditLimit: z.coerce.number().min(0).default(0),

    /* ── Internal ───────────────────────────────────────────── */
    notes: z.string().trim().max(2000).optional().nullable(),
  })
  .strip();

export type CreatePatientInput = z.infer<typeof createPatientSchema>;

export const updatePatientSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    middleName: z.string().trim().max(100).nullable().optional(),
    dateOfBirth: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "dateOfBirth must be YYYY-MM-DD")
      .optional(),
    sex: z.enum(["Male", "Female"]).optional(),
    phone: z.string().trim().nullable().optional(),
    email: z.string().trim().email().nullable().optional().or(z.literal("")),
    bloodGroup: z.string().trim().nullable().optional(),
    address: z.string().trim().max(255).nullable().optional(),
    city: z.string().trim().max(100).nullable().optional(),
    state: z.string().trim().max(100).nullable().optional(),
    country: z.string().trim().max(2).optional(),
    maritalStatus: z
      .enum(["Single", "Married", "Divorced", "Widowed", "Separated", "Other"])
      .nullable()
      .optional(),
    occupation: z.string().trim().max(100).nullable().optional(),
    nationality: z.string().trim().max(100).nullable().optional(),
    religion: z.string().trim().max(100).nullable().optional(),
    billingProfile: z.enum(["Private", "Insurance"]).optional(),
    insurer: z.string().trim().nullable().optional(),
    policyNumber: z.string().trim().nullable().optional(),
    creditLimit: z.coerce.number().min(0).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdatePatientInput = z.infer<typeof updatePatientSchema>;

export const collectVitalsSchema = z
  .object({
    emrId: patientEmrIdSchema,
    temperature: z.coerce.number().min(30).max(45).nullable().optional(),
    pulse: z.coerce.number().int().min(20).max(300).nullable().optional(),
    systolicBp: z.coerce.number().int().min(40).max(300).nullable().optional(),
    diastolicBp: z.coerce.number().int().min(20).max(200).nullable().optional(),
    respiratoryRate: z.coerce.number().int().min(4).max(80).nullable().optional(),
    spo2: z.coerce.number().int().min(50).max(100).nullable().optional(),
    avpu: z.enum(["Alert", "Voice", "Pain", "Unresponsive"]).nullable().optional(),
    weightKg: z.coerce.number().min(0.5).max(500).nullable().optional(),
    heightCm: z.coerce.number().min(20).max(300).nullable().optional(),
    painScore: z.coerce.number().int().min(0).max(10).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export type CollectVitalsInput = z.infer<typeof collectVitalsSchema>;

export const addAllergenSchema = z
  .object({
    emrId: patientEmrIdSchema,
    category: z.enum(["Drug", "Food", "Environmental", "Other"]),
    allergen: z.string().trim().min(1).max(120),
    reaction: z.string().trim().max(255).nullable().optional(),
    severity: z.enum(["Mild", "Moderate", "Severe"]),
  })
  .strict();

export type AddAllergenInput = z.infer<typeof addAllergenSchema>;

export const patientPaymentSchema = z
  .object({
    emrId: patientEmrIdSchema,
    amount: z.coerce.number().positive().max(1_000_000_000),
    method: z.string().trim().min(1).max(40),
    reference: z.string().trim().max(80).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

export type PatientPaymentInput = z.infer<typeof patientPaymentSchema>;

export const clinicalVitalsSchema = z
  .object({
    bloodPressure: z.string().trim().max(50).optional().nullable(),
    pulse: z.coerce.number().optional().nullable(),
    temperature: z.coerce.number().optional().nullable(),
    respiratoryRate: z.coerce.number().optional().nullable(),
    spo2: z.coerce.number().optional().nullable(),
  })
  .partial();

export const createReferralSchema = z
  .object({
    emrId: patientEmrIdSchema,
    type: z.enum(["Internal", "External"]),
    targetSpecialty: z.string().trim().max(120).nullable().optional(),
    targetFacility: z.string().trim().max(200).nullable().optional(),
    priority: z.enum(["Routine", "Urgent", "Emergency"]).default("Routine"),
    referralReason: z.string().trim().min(1).max(1000),
    clinicalNotes: z.string().trim().max(2000).nullable().optional(),
    // Extended clinical package for outbound referrals
    vitals: clinicalVitalsSchema.optional().nullable(),
    diagnosis: z.string().trim().max(1000).optional().nullable(),
    treatments: z.string().trim().max(2000).optional().nullable(),
    prescriptions: z.string().trim().max(2000).optional().nullable(),
  })
  .strict();

export type CreateReferralInput = z.infer<typeof createReferralSchema>;


/* ------------------------------------------------------------- wire shapes */

export type AllergenCategory = "Drug" | "Food" | "Environmental" | "Other";
export type AllergenSeverity = "Mild" | "Moderate" | "Severe";

export interface AllergenWire {
  id: string;
  category: AllergenCategory;
  allergen: string;
  reaction: string | null;
  severity: AllergenSeverity;
  recordedAt: string;
}

export interface PatientWire {
  emrId: string;
  firstName: string;
  lastName: string;
  /** `YYYY-MM-DD` — the date, not a timestamp. */
  dateOfBirth: string;
  sex: "Male" | "Female";
  phone: string | null;
  email: string | null;
  bloodGroup: string | null;
  billingProfile: "Private" | "Insurance";
  insurer?: string;
  policyNumber?: string;
  outstandingBalance: number;
  creditLimit: number;
  registeredAt: string;
  lastVisit?: string;
  allergens: AllergenWire[];
}

/**
 * A ranked search hit — the `PatientRef` the shell combobox consumes
 * (`hms-frontend/components/app-shell/patient-search.tsx`), **not** the full
 * `PatientWire`. §7.4 ranks these server-side, so the combobox no longer
 * filters a client array (guide C.2). Shape decisions:
 *
 *   - `name` is the denormalised "FirstName LastName" the combobox displays.
 *   - `age` is whole completed years computed from `dateOfBirth` against the
 *     server clock (the facility's "today" — `GET /meta/today` — is not wired
 *     into this module yet). A date of birth in the future clamps to 0.
 *   - `phone` is `string | null` here, matching `PatientWire` (the database
 *     column is nullable; the mock contract's non-null string reflects captured
 *     seed data).
 */
export interface PatientSearchHitWire {
  emrId: string;
  name: string;
  sex: "Male" | "Female";
  age: number;
  phone: string | null;
  billingProfile: "Private" | "Insurance";
  outstandingBalance: number;
}