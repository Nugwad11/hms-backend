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