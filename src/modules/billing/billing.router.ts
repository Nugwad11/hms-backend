/**
 * Billing router — three prefixes, one permission.
 *
 * §1.2's billing read surface ships as three per-path router factories so
 * `router.ts` mounts each prefix explicitly (the same shape as nursing and
 * inpatient):
 *
 *   GET /api/v1/billing   — the charge queues, `?patient=`, `?tab=`
 *   GET /api/v1/invoices  — the invoice ledger, `?patient=`, `?billingProfile=`
 *   GET /api/v1/claims    — the insurance claim ledger, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; each route then
 * demands `billing:read`.
 *
 * The mount table's comment named all three mounts `billingRouter` as shorthand;
 * the factories are distinct per path so each prefix is mounted explicitly, as
 * the other multi-path modules do.
 *
 * **Deliberately not here:** every write verb. `billing:write`,
 * `billing:write_off` and `billing:approve_claim` exist in `constants.ts`, but
 * raising an invoice, recording a payment and submitting or approving a claim
 * each write several tables **together** — invoice totals, line `billed` flags,
 * claim state, the payment ledger — and a half-wired verb is worse than an
 * absent one. The write-path gaps are recorded in `BUILD_STATUS.md`.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { listBillLines, listClaims, listInvoices } from "./service.js";
import { billingQuerySchema, claimsQuerySchema, invoicesQuerySchema } from "./schemas.js";

/** `GET /api/v1/billing` — optional `?patient=`, optional `?tab=`. */
export function billingRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: billingQuerySchema }),
    async (req, res) => {
      ok(res, await listBillLines(billingQuerySchema.parse(req.query)));
    },
  );
  return router;
}

/** `GET /api/v1/invoices` — optional `?patient=`, optional `?billingProfile=`. */
export function invoicesRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: invoicesQuerySchema }),
    async (req, res) => {
      ok(res, await listInvoices(invoicesQuerySchema.parse(req.query)));
    },
  );
  return router;
}

/** `GET /api/v1/claims` — optional `?patient=`. */
export function claimsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: claimsQuerySchema }),
    async (req, res) => {
      ok(res, await listClaims(claimsQuerySchema.parse(req.query)));
    },
  );
  return router;
}