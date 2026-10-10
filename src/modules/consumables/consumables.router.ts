/**
 * Consumables router — one path, one permission.
 *
 * §1.2's consumable read surface ships as a single per-path router factory so
 * `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/consumable-requests — the consumable queues, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `consumables:read`.
 *
 * **Deliberately not here:** every write verb. `consumables:write` exists in
 * `constants.ts`, but filling / completing / cancelling a request writes
 * `consumable_requests.state`, the `quantity` / `batch` stamps **and** the
 * stock move together — a half-wired verb is worse than an absent one. The
 * frontend never sends `?state=`: the consumables page's tabs filter the full
 * list client-side.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { listConsumableRequests } from "./service.js";
import { consumableRequestsQuerySchema } from "./schemas.js";

/** `GET /api/v1/consumable-requests` — optional `?patient=` (EMR id or UUID). */
export function consumableRequestsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.CONSUMABLES_READ),
    validate({ query: consumableRequestsQuerySchema }),
    async (req, res) => {
      ok(res, await listConsumableRequests(consumableRequestsQuerySchema.parse(req.query)));
    },
  );
  return router;
}