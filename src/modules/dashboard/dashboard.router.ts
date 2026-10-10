/**
 * Dashboard router — the two KPI paths.
 *
 *   GET /api/v1/dashboard/summary    — the 23-key KPI object
 *   GET /api/v1/dashboard/nav-counts — the 8 sidebar queue depths
 *
 * Both are reads behind `dashboard:read`, both return the plain `{ data }`
 * envelope (they are objects, not `Paginated` lists), and neither takes a query
 * parameter. Mounted from `http/router.ts`.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { emptyQuerySchema } from "./schemas.js";
import { dashboardSummary, navCounts } from "./service.js";

export function dashboardRouter(): Router {
  const router = Router();

  router.get(
    "/summary",
    requirePermission(PERMISSIONS.DASHBOARD_READ),
    validate({ query: emptyQuerySchema }),
    async (_req, res) => {
      ok(res, await dashboardSummary());
    },
  );

  router.get(
    "/nav-counts",
    requirePermission(PERMISSIONS.DASHBOARD_READ),
    validate({ query: emptyQuerySchema }),
    async (_req, res) => {
      ok(res, await navCounts());
    },
  );

  return router;
}