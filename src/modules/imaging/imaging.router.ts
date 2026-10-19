/**
 * Imaging router — one path, one permission.
 *
 * §1.2's imaging read surface ships as a single per-path router factory so
 * `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/imaging-requests — the imaging worklist, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `imaging:read`.
 *
 * **Deliberately not here:** every write verb. `imaging:write` and
 * `imaging:approve` exist in `constants.ts`, but capturing a study or
 * signing off a report means writing `imaging_requests.state`,
 * `capturedAt` / `reportedAt` / `reportNotes` **and** the attachment rows
 * together — and a half-wired verb is worse than an absent one. The frontend
 * never sends `?state=`: the imaging page's tabs filter the full list
 * client-side.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { createImagingRequest, listImagingRequests } from "./service.js";
import { createImagingRequestSchema, imagingRequestsQuerySchema } from "./schemas.js";

/** `GET /api/v1/imaging-requests` — optional `?patient=` (EMR id or patient UUID). */
export function imagingRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.IMAGING_READ),
    validate({ query: imagingRequestsQuerySchema }),
    async (req, res) => {
      ok(res, await listImagingRequests(imagingRequestsQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.IMAGING_WRITE),
    validate({ body: createImagingRequestSchema }),
    async (req, res) => {
      const request = await createImagingRequest(createImagingRequestSchema.parse(req.body));
      created(res, request, `${req.baseUrl}/${request.id}`);
    },
  );
  return router;
}
