/**
 * Billing module — mounting point.
 *
 * §1.2's billing reads plus task 10.12 writes, mounted from `http/router.ts`:
 *
 *   GET /api/v1/billing    GET /api/v1/invoices    GET /api/v1/claims
 *
 * Read routes demand `billing:read`; write routes enforce their specific
 * billing permission and delegate multi-table transactions and auditing to
 * `write-service.ts`.
 */
export { billingRouter, claimsRouter, invoicesRouter, writeOffsRouter } from "./billing.router.js";
