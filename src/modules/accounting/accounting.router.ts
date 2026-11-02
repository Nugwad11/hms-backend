/**
 * Accounting router — `/api/v1/accounting`.
 *
 * Mounted inside the authenticated group; requires `billing:read`.
 *
 *   GET /api/v1/accounting               — consolidated accounting bundle
 *   GET /api/v1/accounting/summary       — executive summary cards
 *   GET /api/v1/accounting/profit-loss   — operating income statement (P&L)
 *   GET /api/v1/accounting/trial-balance — double-entry trial balance ledger
 *   GET /api/v1/accounting/balance-sheet — statement of financial position
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { accountingQuerySchema } from "./schemas.js";
import * as service from "./service.js";

export function accountingRouter(): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: accountingQuerySchema }),
    async (req, res) => {
      const query = accountingQuerySchema.parse(req.query);
      ok(res, await service.getAccountingBundle(query));
    },
  );

  router.get(
    "/summary",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: accountingQuerySchema }),
    async (req, res) => {
      const query = accountingQuerySchema.parse(req.query);
      ok(res, await service.getAccountingSummary(query));
    },
  );

  router.get(
    "/profit-loss",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: accountingQuerySchema }),
    async (req, res) => {
      const query = accountingQuerySchema.parse(req.query);
      ok(res, await service.getProfitLoss(query));
    },
  );

  router.get(
    "/trial-balance",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: accountingQuerySchema }),
    async (req, res) => {
      const query = accountingQuerySchema.parse(req.query);
      ok(res, await service.getTrialBalance(query));
    },
  );

  router.get(
    "/balance-sheet",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: accountingQuerySchema }),
    async (req, res) => {
      const query = accountingQuerySchema.parse(req.query);
      ok(res, await service.getBalanceSheet(query));
    },
  );

  return router;
}
