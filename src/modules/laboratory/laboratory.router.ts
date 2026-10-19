/**
 * Laboratory router — one path, one permission.
 *
 * §1.2's lab read surface ships as a single per-path router factory so
 * `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/lab-requests — the lab worklist, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `lab:read` (the guide's own example registers this path under
 * exactly that permission).
 *
 * **Deliberately not here:** every write verb. `lab:write` and `lab:approve`
 * exist in `constants.ts`, but entering a result or approving/rejecting one
 * means writing `lab_requests.state` **and** `lab_results` **and** the
 * critical-result escalation together — and a half-wired verb is worse than
 * an absent one. The frontend never sends `?state=`: the lab page's tabs
 * filter the full list client-side.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { createLabRequest, listLabRequests } from "./service.js";
import { createLabRequestSchema, labRequestsQuerySchema } from "./schemas.js";

/** `GET /api/v1/lab-requests` — optional `?patient=` (EMR id or patient UUID). */
export function laboratoryRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.LAB_READ),
    validate({ query: labRequestsQuerySchema }),
    async (req, res) => {
      ok(res, await listLabRequests(labRequestsQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.LAB_WRITE),
    validate({ body: createLabRequestSchema }),
    async (req, res) => {
      const request = await createLabRequest(createLabRequestSchema.parse(req.body));
      created(res, request, `${req.baseUrl}/${request.id}`);
    },
  );
  return router;
}
