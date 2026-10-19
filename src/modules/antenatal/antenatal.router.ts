/**
 * Antenatal router — one path, one permission.
 *
 * §1.2's antenatal read surface ships as a single per-path router factory so
 * `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/antenatal — the enrollment list, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `antenatal:read`.
 *
 * **Deliberately not here:** every write verb. `antenatal:write` exists in
 * `constants.ts`, but booking an enrollment, recording a visit and recording
 * the outcome write the enrollment row **and** its JSONB `visits` **and** the
 * outcome stamp together — and a half-wired verb is worse than an absent one.
 * The page filters its worklist client-side, so there is no `?state=` pill.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { createAntenatalEnrollment, listAntenatalEnrollments } from "./service.js";
import { createAntenatalEnrollmentSchema, antenatalQuerySchema } from "./schemas.js";

/** `GET /api/v1/antenatal` — optional `?patient=` (EMR id or patient UUID). */
export function antenatalRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.ANTENATAL_READ),
    validate({ query: antenatalQuerySchema }),
    async (req, res) => {
      ok(res, await listAntenatalEnrollments(antenatalQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.ANTENATAL_WRITE),
    validate({ body: createAntenatalEnrollmentSchema }),
    async (req, res) => {
      const enrollment = await createAntenatalEnrollment(createAntenatalEnrollmentSchema.parse(req.body));
      created(res, enrollment, `${req.baseUrl}/${encodeURIComponent(enrollment.patientEmrId)}`);
    },
  );
  return router;
}