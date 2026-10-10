/**
 * Procedures router — one path, one permission.
 *
 * §1.2's procedure read surface ships as a single per-path router factory so
 * `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/procedures — the procedure list, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `procedures:read`.
 *
 * **Deliberately not here:** every write verb. `procedures:write` exists in
 * `constants.ts`, but starting / concluding / cancelling a procedure writes
 * `procedure_requests.status` and its stamp **and** the checklist verification
 * and the bill line together — a half-wired verb is worse than an absent one.
 * The frontend never sends `?state=`: the procedure page's status pills filter
 * the full list client-side.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { listProcedureRequests } from "./service.js";
import { proceduresQuerySchema } from "./schemas.js";

/** `GET /api/v1/procedures` — optional `?patient=` (EMR id or patient UUID). */
export function proceduresRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.PROCEDURES_READ),
    validate({ query: proceduresQuerySchema }),
    async (req, res) => {
      ok(res, await listProcedureRequests(proceduresQuerySchema.parse(req.query)));
    },
  );
  return router;
}