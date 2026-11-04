/**
 * Billing — wire schemas.
 *
 * §1.2's billing read surface declares three lists. Two of them declare the
 * billing block of `hms-frontend/lib/types.ts`; the third has no frontend type
 * at all. Deliberate divergences, recorded in `BUILD_STATUS.md`:
 *
 *   - **`/billing` serves the seven-category `BillLine` contract**, not the
 *     page-local `UnbilledLine` from `lib/mock-data.ts`. `lib/types.ts` declares
 *     `BillLine` with all seven `BILLING_CATEGORIES`; the mock's `UnbilledLine`
 *     narrows `category` to `"Lab" | "Procedure" | "Radiology"`. The contract
 *     type is the real one, so the wire uses it and the client narrows if it
 *     wants the mock's three.
 *   - **`/billing` adds `patientEmrId` / `patientName`.** §1.2: "Embedded as
 *     `patientName` on every clinical list response"; the `UnbilledLine` the
 *     page actually renders needs both to link the patient, and `BillLine`
 *     carries neither.
 *   - **Wire `id` on a bill line is the row UUID.** `bill_lines` has no
 *     business-id column and §1.6's table lists no format for one — the same
 *     rule as `vital_readings`, `clinical_tasks` and the other nursing models.
 *   - **The guide says `GET /billing/unbilled?tab=…`; the mount table says
 *     `GET /billing`.** The frontend's own router and `http/router.ts`'s mount
 *     comment fix `/billing`, so that is the path shipped; the `?tab=` parameter
 *     is kept, selecting one of the eight `BILLING_TABS`. The divergence is
 *     recorded rather than reconciled, because the path is not negotiable here.
 *   - **`/invoices` has no frontend type.** `lib/types.ts` declares no
 *     `Invoice` (nor any `Payment`), so this read serves the real Prisma
 *     `Invoice` row shape — money as display numbers, nullable columns kept
 *     `null` because there is no `?:` contract to honour. Wire `id` is the
 *     `invoiceNumber` business column; §1.6 registers no invoice series, so the
 *     value is passed through whatever the write path assigned, never invented.
 *   - **`/claims` maps to the exact `Claim` contract.** `id` is the `claimId`
 *     (`CLM/YY/MM/NNNN`, §1.6), `insurer` is `insurerName`, `lines` is the
 *     denormalised `lineCount`, and `paidAt` / `paCode` are omitted rather than
 *     `null` when absent.
 *   - **The `ClaimState` union is `"Draft" | "Open" | "Paid"`**, matching
 *     `CLAIM_STATES` and `lib/types.ts`. `schema.prisma` documents "Rejected" as
 *     a state an insurer can set; the read surface passes whatever the column
 *     holds through verbatim rather than discarding a real claim.
 *
 * There is no `?state=` on `/claims` and no `?billed=` on `/billing`: neither
 * the claims page nor the billing page filters server-side (the page's tabs are
 * client-side). `/billing`'s `?tab=` maps straight to the `tab` column the queue
 * is presented under, which `schema.prisma` documents as the billing queue tab.
 */
import { z } from "zod";

import {
  BILLING_TABS,
  type BillingCategory,
  type BillingTab,
} from "../../config/constants.js";
import {
  BILLING_PROFILES,
  type BillingProfile,
  type ClaimState,
} from "../../shared/status-registry.js";
import { patientEmrIdSchema } from "../patients/schemas.js";

/* --------------------------------------------------------------- queries */

/**
 * The `?patient=` filter, shared by all three lists (ADR-004: accept either an
 * EMR id or a patient UUID). `.strip()` on each schema keeps the wire tolerant
 * of unknown query parameters — a browser link or a future frontend version may
 * send a key this server does not know yet, and rejecting the request for it
 * would turn a harmless addition into an outage.
 */
const patientFilter = z.union([patientEmrIdSchema, z.uuid()]).optional();

/**
 * `GET /billing` — the charge queues, optional `?patient=` and `?tab=`. The
 * `tab` value is one of the eight `BILLING_TABS`; when omitted no tab predicate
 * is applied and every live line is returned, because the page owns the
 * "Unbilled" default and re-filters client-side.
 */
export const billingQuerySchema = z
  .object({
    patient: patientFilter,
    tab: z.enum(BILLING_TABS).optional(),
  })
  .strip();

export type BillingQuery = z.infer<typeof billingQuerySchema>;

/**
 * `GET /invoices` — the invoice ledger, optional `?patient=` and
 * `?billingProfile=` (the guarded `"Private" | "Insurance"` vocabulary).
 */
export const invoicesQuerySchema = z
  .object({
    patient: patientFilter,
    billingProfile: z.enum(BILLING_PROFILES).optional(),
  })
  .strip();

export type InvoicesQuery = z.infer<typeof invoicesQuerySchema>;

/** `GET /claims` — the insurance claim ledger, optional `?patient=` only. */
export const claimsQuerySchema = z
  .object({
    patient: patientFilter,
  })
  .strip();

export type ClaimsQuery = z.infer<typeof claimsQuerySchema>;

/* ------------------------------------------------------------- wire shapes */

/** A charge category — the exact seven `BILLING_CATEGORIES`. */
export type BillingCategoryWire = BillingCategory;

/** A billing queue tab — the eight `BILLING_TABS`. */
export type UnbilledTabWire = BillingTab;

/** The contract's `ClaimState` union — matches `CLAIM_STATES`. */
export type ClaimStateWire = ClaimState;

/** The guarded invoice profile vocabulary — matches `BILLING_PROFILES`. */
export type BillingProfileWire = BillingProfile;

/**
 * A bill line. This is the seven-category `BillLine` contract **plus** §1.2's
 * `patientEmrId` / `patientName` embed. There is deliberately no `tab` field:
 * the queue is how the list is filtered, not a property of the wire row, and
 * the contract has no such field.
 */
export interface BillLineWire {
  /** The row UUID — `bill_lines` has no business id (see header). */
  id: string;
  patientEmrId: string;
  patientName: string;
  description: string;
  category: BillingCategoryWire;
  serviceCentre: string;
  /** `Decimal(18,2)` → a display number (`shared/money.ts`). */
  amount: number;
  orderedAt: string;
  billed: boolean;
}

/**
 * The real Prisma `Invoice` row shape — no frontend contract exists, so nothing
 * is dropped. Money columns are display numbers; nullable columns stay `null`
 * (there is no `?:` field to omit from).
 */
export interface InvoiceWire {
  /** The `invoiceNumber` business column, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  billingProfile: BillingProfileWire;
  insurerName: string | null;
  policyNumber: string | null;
  paCode: string | null;
  subtotal: number;
  discount: number;
  vat: number;
  total: number;
  amountPaid: number;
  balance: number;
  issuedAt: string;
  /** Settled = `balance === 0`; voided = `voidedAt !== null` (no `state` column). */
  voidedAt: string | null;
  voidReason: string | null;
}

export interface InvoiceDetailPatientWire {
  id: string;
  emrId: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  dateOfBirth: string;
  sex: string;
}

export interface InvoiceDetailLineWire {
  id: string;
  description: string;
  category: BillingCategoryWire;
  serviceCentre: string;
  amount: number;
  orderedAt: string;
  billed: boolean;
}

export interface InvoiceDetailPaymentWire {
  id: string;
  amount: number;
  method: string;
  receivedAt: string;
  receivedById: string | null;
  reference: string | null;
}

export interface InvoiceDetailClaimWire {
  id: string;
  claimId: string;
  insurerName: string;
  amount: number;
  state: string;
  raisedAt: string;
  paCode: string | null;
}

export interface InvoiceDetailWire extends InvoiceWire {
  patient: InvoiceDetailPatientWire;
  lines: InvoiceDetailLineWire[];
  payments: InvoiceDetailPaymentWire[];
  claims: InvoiceDetailClaimWire[];
}

/** The exact `Claim` contract — `insurer`/`lines` rename `insurerName`/`lineCount`. */
export interface ClaimWire {
  /** The `CLM/YY/MM/NNNN` business id, not the row UUID. */
  id: string;
  patientEmrId: string;
  patientName: string;
  /** The `insurerName` column; the contract calls it `insurer`. */
  insurer: string;
  amount: number;
  state: ClaimStateWire;
  /** The denormalised `lineCount`; the contract calls it `lines`. */
  lines: number;
  raisedAt: string;
  /** Omitted until the claim is paid, never sent as `null`. */
  paidAt?: string;
  /** Omitted until a pre-authorisation code is recorded, never `null`. */
  paCode?: string;
}