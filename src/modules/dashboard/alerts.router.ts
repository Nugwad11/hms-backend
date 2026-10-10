/**
 * Alerts router.
 *
 *   GET /api/v1/alerts — the topbar feed, a bare array in `{ data }`.
 *
 * ## Permission: `dashboard:read`, not a missing `alerts:read`
 *
 * `lib/alerts.ts` is the dashboard topbar's data source and there is **no**
 * `alerts:read` in the permission vocabulary (`constants.ts`). Inventing one
 * would create a permission no role can be granted and no seed populates, so the
 * route reuses the permission that already guards the surface it belongs to.
 * Recorded in `BUILD_STATUS.md`.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { emptyQuerySchema } from "./schemas.js";
import { alerts } from "./service.js";

export function alertsRouter(): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(PERMISSIONS.DASHBOARD_READ),
    validate({ query: emptyQuerySchema }),
    async (_req, res) => {
      ok(res, await alerts());
    },
  );

  return router;
}