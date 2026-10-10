/**
 * Inpatient router — three prefixes, one permission.
 *
 * §1.2's read surface ships as three per-path router factories so `router.ts`
 * mounts each prefix explicitly (the same shape as directory):
 *
 *   GET /api/v1/wards       — the bed board's groups, beds nested
 *   GET /api/v1/beds        — every active bed, or `?patient=`'s bed
 *   GET /api/v1/admissions  — the queue, `?patient=` / `?inbound=`
 *
 * The group mount applies `authenticate` + `requireTenant`; each route then
 * demands `inpatient:read`.
 *
 * **Deliberately not here:** every write verb. `inpatient:write`,
 * `inpatient:admit` and `inpatient:discharge` exist in `constants.ts`, but the
 * admit/discharge flow lands with the Inpatient Care write surface — recording
 * a state change means touching `beds.status`, `admissions.admittedAt` and the
 * bed charge ledger together, and a half-wired verb is worse than an absent one.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import { admissionsQuerySchema, bedsQuerySchema } from "./schemas.js";
import { listAdmissions, listBeds, listWards } from "./service.js";

/** `GET /api/v1/wards` — no query parameters, so no schema to validate. */
export function wardsRouter(): Router {
  const router = Router();
  router.get("/", requirePermission(PERMISSIONS.INPATIENT_READ), async (_req, res) => {
    ok(res, await listWards());
  });
  return router;
}

/** `GET /api/v1/beds` — optional `?patient=` (EMR id or patient UUID). */
export function bedsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.INPATIENT_READ),
    validate({ query: bedsQuerySchema }),
    async (req, res) => {
      ok(res, await listBeds(bedsQuerySchema.parse(req.query)));
    },
  );
  return router;
}

/** `GET /api/v1/admissions` — optional `?patient=` and `?inbound=`. */
export function admissionsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.INPATIENT_READ),
    validate({ query: admissionsQuerySchema }),
    async (req, res) => {
      ok(res, await listAdmissions(admissionsQuerySchema.parse(req.query)));
    },
  );
  return router;
}
