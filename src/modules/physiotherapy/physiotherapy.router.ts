/**
 * Physiotherapy router — one path, one permission.
 *
 * §1.2's physiotherapy read surface ships as a single per-path router factory
 * so `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/physiotherapy — the registration list, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `physiotherapy:read`.
 *
 * **Deliberately not here:** every write verb. `physiotherapy:write` exists in
 * `constants.ts`, but registering a patient, recording a session and
 * decrementing `sessionsAvailable` write the session row **and** its JSONB
 * `sessionNotes` **and** the discharge stamp together — and a half-wired verb
 * is worse than an absent one. The page partitions upcoming/past client-side,
 * so there is no `?state=` pill to serve.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, noContent, ok } from "../../http/response.js";
import {
  createPhysiotherapySession,
  deletePhysiotherapySession,
  listPhysiotherapySessions,
  updatePhysiotherapySession,
} from "./service.js";
import {
  createPhysiotherapySessionSchema,
  physiotherapySessionIdParam,
  physiotherapyQuerySchema,
  updatePhysiotherapySessionSchema,
} from "./schemas.js";

/** `GET /api/v1/physiotherapy` — optional `?patient=` (EMR id or patient UUID). */
export function physiotherapyRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.PHYSIOTHERAPY_READ),
    validate({ query: physiotherapyQuerySchema }),
    async (req, res) => {
      ok(res, await listPhysiotherapySessions(physiotherapyQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.PHYSIOTHERAPY_WRITE),
    validate({ body: createPhysiotherapySessionSchema }),
    async (req, res) => {
      const session = await createPhysiotherapySession(createPhysiotherapySessionSchema.parse(req.body));
      created(res, session, `${req.baseUrl}/${session.id}`);
    },
  );
  router.patch(
    "/:id",
    requirePermission(PERMISSIONS.PHYSIOTHERAPY_WRITE),
    validate({ params: physiotherapySessionIdParam, body: updatePhysiotherapySessionSchema }),
    async (req, res) => {
      const { id } = physiotherapySessionIdParam.parse(req.params);
      const updated = await updatePhysiotherapySession(id, updatePhysiotherapySessionSchema.parse(req.body));
      ok(res, updated);
    },
  );
  router.delete(
    "/:id",
    requirePermission(PERMISSIONS.PHYSIOTHERAPY_WRITE),
    validate({ params: physiotherapySessionIdParam }),
    async (req, res) => {
      const { id } = physiotherapySessionIdParam.parse(req.params);
      await deletePhysiotherapySession(id);
      noContent(res);
    },
  );
  return router;
}