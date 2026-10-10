/**
 * Encounters router.
 *
 * `GET /api/v1/encounters` — the clinic queue, optional `?patient=` (EMR id or
 * patient UUID, ADR-004). The group mount in `router.ts` applies `authenticate`
 * + `requireTenant`; the route then demands `encounters:read`.
 *
 * The sign/close verb (`encounters:sign`) is deliberately not here: this module
 * ships the §1.2 read surface. Chart/SOAP writes land with the Chart/SOAP flow.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { listEncounters } from "./service.js";
import { encountersQuerySchema } from "./schemas.js";

export function encountersRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.ENCOUNTERS_READ),
    validate({ query: encountersQuerySchema }),
    async (req, res) => {
      ok(res, await listEncounters(encountersQuerySchema.parse(req.query)));
    },
  );
  return router;
}