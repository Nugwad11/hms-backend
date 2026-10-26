/**
 * Medical-reports router — list and request creation.
 *
 * §1.2's medical-reports read surface ships as a single per-path router factory
 * so `router.ts` mounts it explicitly:
 *
 *   GET /api/v1/medical-reports — the report list, `?patient=`
 *   POST /api/v1/medical-reports — create a request
 *
 * The group mount applies `authenticate` + `requireTenant`; the route then
 * routes demand their corresponding read/write permission. Approving a report,
 * adding a note and releasing it remain separate workflow transitions.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { createMedicalReport, listMedicalReports } from "./service.js";
import { createMedicalReportSchema, medicalReportsQuerySchema } from "./schemas.js";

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
  router.post(
    "/",
    requirePermission(PERMISSIONS.REPORTS_WRITE),
    validate({ body: createMedicalReportSchema }),
    async (req, res) => {
      created(res, await createMedicalReport(createMedicalReportSchema.parse(req.body)));
    },
  );
  return router;
}