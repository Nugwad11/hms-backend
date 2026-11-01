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