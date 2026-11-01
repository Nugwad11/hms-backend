/**
 * Referrals — wire schemas.
 *
 * The §1.2 referrals read surface (`GET /api/v1/referrals`) maps the frontend
 * contract's `Referral` (`hms-frontend/lib/types.ts`) onto the `referrals`
 * table. Deliberate divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - **Wire `id` is the row UUID.** There is no `RF/…` business-id column
 *     (unlike physiotherapy's `PT/…` or laboratory's `LAB/…`); the mock's
 *     `RF-01` was a placeholder, and §1.6 registers no referral id series.
 *   - **`companyId` is the related company's row UUID** — the same identity
 *     the directory module exposes for `/referral-companies` — and
 *     `companyName` is that company's `name`, resolved through the required
 *     `company` relation. The company is never null.
 *   - **`createdAt` is a timestamp** (`@db.Timestamptz`), serialised ISO-8601.
 *
 * The contract carries no patient, reason, response window or response notes,
 * so those columns are deliberately not selected.
 *
 * There is **no `?patient=`** here: the contract has no patient identity to
 * filter by (a referral's `patientId` is optional and not exposed), and the
 * page shows the whole ledger. The query therefore strips everything and
 * exists only so unknown query keys stay harmless.
 */
import { z } from "zod";

/**
 * The list query: nothing is known. `.strip()` keeps the wire tolerant of
 * unknown query parameters — a browser link or a future frontend version may
 * send a key this server does not know yet, and rejecting the request for it
 * would turn a harmless addition into an outage.
 */
export const referralsQuerySchema = z.object({}).strip();

export type ReferralsQuery = z.infer<typeof referralsQuerySchema>;

export const inboundReferralSchema = z.object({
  facilityId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  companyName: z.string().trim().min(1).max(200).optional(),
  referrerName: z.string().trim().min(1).max(150),
  phone: z.string().trim().min(1).max(50),
  priority: z.enum(["Routine", "Urgent", "Emergency"]).default("Routine"),
  specialty: z.string().trim().max(120).optional(),
  reason: z.string().trim().min(1).max(1000),
  clinicalNotes: z.string().trim().max(2000).optional(),
  // Patient details (for registering/attaching patient)
  patient: z
    .object({
      firstName: z.string().trim().min(1).max(100),
      lastName: z.string().trim().min(1).max(100),
      dateOfBirth: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "dateOfBirth must be YYYY-MM-DD"),
      sex: z.enum(["Male", "Female"]),
      phone: z.string().trim().max(50).optional(),
      email: z.string().trim().email().max(150).optional().or(z.literal("")),
      address: z.string().trim().max(255).optional(),
      bloodGroup: z.string().trim().max(10).optional(),
      billingProfile: z.enum(["Private", "Insurance"]).default("Private"),
      insurer: z.string().trim().optional(),
      policyNumber: z.string().trim().optional(),
    })
    .optional(),
  // Clinical package
  vitals: z
    .object({
      bloodPressure: z.string().trim().max(50).optional().nullable(),
      pulse: z.coerce.number().optional().nullable(),
      temperature: z.coerce.number().optional().nullable(),
      respiratoryRate: z.coerce.number().optional().nullable(),
      spo2: z.coerce.number().optional().nullable(),
    })
    .partial()
    .optional(),
  diagnosis: z.string().trim().max(1000).optional(),
  treatments: z.string().trim().max(2000).optional(),
  prescriptions: z.string().trim().max(2000).optional(),
});

export type InboundReferralInput = z.infer<typeof inboundReferralSchema>;

/* ------------------------------------------------------------- wire shapes */

export interface ReferralWire {
  /** The row UUID — `referrals` has no business id. */
  id: string;
  /** The related company's row UUID. */
  companyId: string;
  /** The related company's display name. */
  companyName: string;
  referrerName: string;
  phone: string;
  createdAt: string;
  reason?: string | null;
  responseDueAt?: string | null;
  patient?: {
    id: string;
    emrId: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    dateOfBirth: string;
    sex: string;
  } | null;
}