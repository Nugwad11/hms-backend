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
import { created, noContent, ok } from "../../http/response.js";
import {
  admissionIdParam,
  admissionsQuerySchema,
  bedIdParam,
  bedsQuerySchema,
  createAdmissionSchema,
  createBedSchema,
  createWardSchema,
  dischargeAdmissionSchema,
  dischargeAdmissionWithIdSchema,
  updateBedSchema,
  updateWardSchema,
  wardIdParam,
} from "./schemas.js";
import {
  createAdmission,
  createBed,
  createWard,
  deleteBed,
  deleteWard,
  dischargeAdmission,
  getBedDetails,
  getWardDetails,
  listAdmissions,
  listBeds,
  listDetailedBeds,
  listDetailedWards,
  listWards,
  updateBed,
  updateWard,
} from "./service.js";

/** `GET /api/v1/wards` — list wards (detailed or legacy bed-board), get/create/update/delete. */
export function wardsRouter(): Router {
  const router = Router();

  router.get("/", requirePermission(PERMISSIONS.INPATIENT_READ), async (req, res) => {
    if (req.query.detailed === "true") {
      ok(res, await listDetailedWards());
    } else {
      ok(res, await listWards());
    }
  });

  router.get("/detailed", requirePermission(PERMISSIONS.INPATIENT_READ), async (_req, res) => {
    ok(res, await listDetailedWards());
  });

  router.get(
    "/:id",
    requirePermission(PERMISSIONS.INPATIENT_READ),
    validate({ params: wardIdParam }),
    async (req, res) => {
      const { id } = wardIdParam.parse(req.params);
      ok(res, await getWardDetails(id));
    },
  );

  router.post(
    "/",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    requireJsonBody,
    validate({ body: createWardSchema }),
    async (req, res) => {
      const record = await createWard(createWardSchema.parse(req.body));
      created(res, record, `${req.baseUrl}/${record.id}`);
    },
  );

  router.patch(
    "/:id",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    requireJsonBody,
    validate({ params: wardIdParam, body: updateWardSchema }),
    async (req, res) => {
      const { id } = wardIdParam.parse(req.params);
      const record = await updateWard(id, updateWardSchema.parse(req.body));
      ok(res, record);
    },
  );

  router.delete(
    "/:id",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    validate({ params: wardIdParam }),
    async (req, res) => {
      const { id } = wardIdParam.parse(req.params);
      await deleteWard(id);
      noContent(res);
    },
  );

  router.post(
    "/:id/beds",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    requireJsonBody,
    validate({ params: wardIdParam, body: createBedSchema.omit({ wardId: true }) }),
    async (req, res) => {
      const { id: wardId } = wardIdParam.parse(req.params);
      const parsed = createBedSchema.omit({ wardId: true }).parse(req.body);
      const record = await createBed({ ...parsed, wardId });
      created(res, record, `${req.baseUrl}/${wardId}/beds/${record.id}`);
    },
  );

  router.patch(
    "/beds/:id",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    requireJsonBody,
    validate({ params: bedIdParam, body: updateBedSchema }),
    async (req, res) => {
      const { id } = bedIdParam.parse(req.params);
      const record = await updateBed(id, updateBedSchema.parse(req.body));
      ok(res, record);
    },
  );

  router.delete(
    "/beds/:id",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    validate({ params: bedIdParam }),
    async (req, res) => {
      const { id } = bedIdParam.parse(req.params);
      await deleteBed(id);
      noContent(res);
    },
  );

  return router;
}

/** `GET /api/v1/beds` — list beds (detailed or query), get/update/delete. Note: creation is routed via /wards/:id/beds. */
export function bedsRouter(): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(PERMISSIONS.INPATIENT_READ),
    async (req, res) => {
      if (req.query.detailed === "true" || typeof req.query.wardId === "string") {
        ok(res, await listDetailedBeds(req.query.wardId as string | undefined));
      } else {
        const query = bedsQuerySchema.parse(req.query);
        ok(res, await listBeds(query));
      }
    },
  );

  router.get("/detailed", requirePermission(PERMISSIONS.INPATIENT_READ), async (req, res) => {
    ok(res, await listDetailedBeds(req.query.wardId as string | undefined));
  });

  router.get(
    "/:id",
    requirePermission(PERMISSIONS.INPATIENT_READ),
    validate({ params: bedIdParam }),
    async (req, res) => {
      const { id } = bedIdParam.parse(req.params);
      ok(res, await getBedDetails(id));
    },
  );

  router.patch(
    "/:id",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    requireJsonBody,
    validate({ params: bedIdParam, body: updateBedSchema }),
    async (req, res) => {
      const { id } = bedIdParam.parse(req.params);
      const record = await updateBed(id, updateBedSchema.parse(req.body));
      ok(res, record);
    },
  );

  router.delete(
    "/:id",
    requirePermission(PERMISSIONS.INPATIENT_WRITE),
    validate({ params: bedIdParam }),
    async (req, res) => {
      const { id } = bedIdParam.parse(req.params);
      await deleteBed(id);
      noContent(res);
    },
  );

  return router;
}

/** `GET /api/v1/admissions` — list/admit/discharge. */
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

  router.post(
    "/discharge",
    requirePermission(PERMISSIONS.INPATIENT_DISCHARGE),
    requireJsonBody,
    validate({ body: dischargeAdmissionWithIdSchema }),
    async (req, res) => {
      const parsed = dischargeAdmissionWithIdSchema.parse(req.body);
      const record = await dischargeAdmission(parsed.admissionId, parsed);
      ok(res, record);
    },
  );

  router.post(
    "/:id/discharge",
    requirePermission(PERMISSIONS.INPATIENT_DISCHARGE),
    requireJsonBody,
    validate({ params: admissionIdParam, body: dischargeAdmissionSchema }),
    async (req, res) => {
      const { id } = admissionIdParam.parse(req.params);
      const record = await dischargeAdmission(id, dischargeAdmissionSchema.parse(req.body));
      ok(res, record);
    },
  );

  return router;
}
