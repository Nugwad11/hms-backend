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
 * `POST /admissions` is the initial admit flow: it atomically claims an
 * available bed and creates the admission. Bed reassignment and discharge are
 * separate workflows and remain unavailable here.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { admissionsQuerySchema, bedsQuerySchema, createAdmissionSchema } from "./schemas.js";
import { createAdmission, listAdmissions, listBeds, listWards } from "./service.js";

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
  router.post(
    "/",
    requirePermission(PERMISSIONS.INPATIENT_ADMIT),
    requireJsonBody,
    validate({ body: createAdmissionSchema }),
    async (req, res) => {
      const record = await createAdmission(createAdmissionSchema.parse(req.body));
      created(res, record, `${req.baseUrl}/${record.id}`);
    },
  );
  return router;
}
