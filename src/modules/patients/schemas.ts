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