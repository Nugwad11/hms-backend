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
 * `/patients` itself is unaffected), and the `/` list route and `/search`
 * literal routes are registered first, so there is no shadowing. `/search`
 * **must** precede the wildcard: `*emrId` would otherwise match `/search` as a
 * single segment, and `patientParamsSchema` would reject the non-EMR id with a
 * 422 before the literal route could answer.
 *
 * ## Permission
 *
 * Every route sits in the authenticated group (`router.ts` applies
 * `authenticate` + `requireTenant`) and demands `patients:read` itself. The
 * bearable-read rule is relaxed here the way the guide's module headers do:
 * patient demographics are the least sensitive records in the system and the
 * registration desk cannot do its job on a write-only subset.
 */
import { Router } from "express";
import { created, ok, sendPaginated } from "../../http/response.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { createPatient, getPatient, listPatients, searchPatients } from "./service.js";
import {
  createPatientSchema,
  patientParamsSchema,
  patientSearchQuerySchema,
  patientsListQuerySchema,
} from "./schemas.js";

const router = Router();

router.get(
  "/",
  requirePermission("patients:read"),
  validate({ query: patientsListQuerySchema }),
  async (req, res) => {
    sendPaginated(res, await listPatients(patientsListQuerySchema.parse(req.query)));
  },
);

router.post(
  "/",
  requirePermission("patients:write"),
  validate({ body: createPatientSchema }),
  async (req, res) => {
    const data = createPatientSchema.parse(req.body);
    const result = await createPatient(data);
    created(res, result, `/api/v1/patients/${encodeURIComponent(result.emrId)}`);
  },
);

// Before `/*emrId`: the wildcard would swallow the literal `/search` and reject
// it as a malformed EMR id (see the header comment).
router.get(
  "/search",
  requirePermission("patients:read"),
  validate({ query: patientSearchQuerySchema }),
  async (req, res) => {
    ok(res, await searchPatients(patientSearchQuerySchema.parse(req.query)));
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