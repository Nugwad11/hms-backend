/**
 * Billing module — mounting point.
 *
 * §1.2's billing read surface lands as three read-only routes (task "7.12 —
 * billing"), mounted from `http/router.ts`:
 *
 *   GET /api/v1/billing    GET /api/v1/invoices    GET /api/v1/claims
 *
 * Three router factories, each guarded by `billing:read`. The write verbs
 * (`billing:write`, `billing:write_off`, `billing:approve_claim`) are
 * deliberately absent — raising an invoice, recording a payment and submitting
 * or approving a claim each span several tables and land with the Billing write
 * flow; see `billing.router.ts`.
 */
export { billingRouter, claimsRouter, invoicesRouter } from "./billing.router.js";