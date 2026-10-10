/**
 * Medical-reports router — one path, one permission.
 *
 * §1.2's medical-reports read surface ships as a single per-path router factory
 * so `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/medical-reports — the report list, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * demands `medical_reports:read`.
 *
 * **Deliberately not here:** every write verb. There is no `medical_reports`
 * write permission in `constants.ts` at all — raising that vocabulary is a
 * decision for the module's write flow, not this read task. Approving a
 * report, adding a note and releasing it each write the row **and** its audit
 * trail; the page filters its tabs client-side, so there is no `?state=` pill.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { listMedicalReports } from "./service.js";
import { medicalReportsQuerySchema } from "./schemas.js";

/** `GET /api/v1/medical-reports` — optional `?patient=` (EMR id or patient UUID). */
export function medicalReportsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.REPORTS_READ),
    validate({ query: medicalReportsQuerySchema }),
    async (req, res) => {
      ok(res, await listMedicalReports(medicalReportsQuerySchema.parse(req.query)));
    },
  );
  return router;
}