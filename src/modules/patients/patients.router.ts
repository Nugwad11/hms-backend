/**
 * Patients router.
 *
 * ## Why `*emrId` and not `:emrId`
 *
 * EMR ids are four path segments (`EMR/16/05/0001`). A `:emrId` parameter
 * matches exactly one segment in Express 5, so the profile route uses the
 * `*emrId` wildcard — pinned in `scripts/probe-wildcard-routes.ts`. Express
 * hands a multi-segment wildcard to `req.params` as an **array**; `patientParamsSchema`
 * rejoins it before the EMR pattern is validated.
 *
 * The empty wildcard does not match the bare `/patients` (the probe shows
 * `/patients` itself is unaffected), and this route is registered after the
 * literal list route, so there is no shadowing.
 *
 * ## Permission
 *
 * Both routes sit in the authenticated group (`router.ts` applies
 * `authenticate` + `requireTenant`) and demand `patients:read` themselves. The
 * bearable-read rule is relaxed here the way the guide's module headers do:
 * patient demographics are the least sensitive records in the system and the
 * registration desk cannot do its job on a write-only subset.
 */
import { Router } from "express";
import { ok, sendPaginated } from "../../http/response.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { getPatient, listPatients } from "./service.js";
import { patientParamsSchema, patientsListQuerySchema } from "./schemas.js";

const router = Router();

router.get(
  "/",
  requirePermission("patients:read"),
  validate({ query: patientsListQuerySchema }),
  async (req, res) => {
    sendPaginated(res, await listPatients(patientsListQuerySchema.parse(req.query)));
  },
);

router.get(
  "/*emrId",
  requirePermission("patients:read"),
  validate({ params: patientParamsSchema }),
  async (req, res) => {
    const { emrId } = patientParamsSchema.parse(req.params);
    ok(res, await getPatient(emrId));
  },
);

/** Factory so `router.ts` can mount a fresh router per `createApp`. */
export function patientsRouter(): Router {
  return router;
}