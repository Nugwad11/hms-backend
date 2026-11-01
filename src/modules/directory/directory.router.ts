/**
 * Directory routers.
 *
 * One factory per list path, so `router.ts` can mount each at its fixed
 * prefix without nesting a second router (the mount rule in `router.ts`): the
 * routes are registered directly on the router each factory returns.
 *
 * `/drugs/batches` and `/beds/occupancy` mount at `/drugs` and `/beds` and
 * register their literal subpaths — the same layout the future pharmacy and
 * inpatient modules will use, so no path a client already knows moves when a
 * domain module absorbs these lists.
 *
 * ## Permissions
 *
 * The group mount in `router.ts` applies `authenticate` + `requireTenant`; each
 * route then demands its own read permission:
 *
 *   `/clinics`, `/departments`, `/resources` → `scheduling:read`
 *   `/medical-history`              → `patients:read`
 *   `/referral-companies`           → `referrals:read`
 *   `/drugs/batches`                → `pharmacy:read`
 *   `/beds/occupancy`               → `inpatient:read`
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import {
  bedOccupancy,
  createMedicalHistory,
  createReferralCompany,
  listDepartments,
  listClinics,
  listDrugBatches,
  listMedicalHistory,
  listReferralCompanies,
  listResources,
} from "./service.js";
import {
  createMedicalHistorySchema,
  createReferralCompanySchema,
  medicalHistoryQuerySchema,
} from "./schemas.js";

export function clinicsRouter(): Router {
  const router = Router();
  router.get("/", requirePermission(PERMISSIONS.SCHEDULING_READ), async (_req, res) => {
    ok(res, await listClinics());
  });
  return router;
}

export function departmentsRouter(): Router {
  const router = Router();
  router.get("/", requirePermission(PERMISSIONS.SCHEDULING_READ), async (_req, res) => {
    ok(res, await listDepartments());
  });
  return router;
}

export function resourcesRouter(): Router {
  const router = Router();
  router.get("/", requirePermission(PERMISSIONS.SCHEDULING_READ), async (_req, res) => {
    ok(res, await listResources());
  });
  return router;
}

export function medicalHistoryRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.PATIENTS_READ),
    validate({ query: medicalHistoryQuerySchema }),
    async (req, res) => {
      ok(res, await listMedicalHistory(medicalHistoryQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.PATIENTS_WRITE),
    validate({ body: createMedicalHistorySchema }),
    async (req, res) => {
      const entry = await createMedicalHistory(createMedicalHistorySchema.parse(req.body));
      created(res, entry, `${req.baseUrl}/${entry.id}`);
    },
  );
  return router;
}

export function referralCompaniesRouter(): Router {
  const router = Router();
  router.get("/", requirePermission(PERMISSIONS.REFERRALS_READ), async (_req, res) => {
    ok(res, await listReferralCompanies());
  });
  router.post(
    "/",
    requirePermission(PERMISSIONS.REFERRALS_WRITE),
    validate({ body: createReferralCompanySchema }),
    async (req, res) => {
      const company = await createReferralCompany(createReferralCompanySchema.parse(req.body));
      created(res, company, `${req.baseUrl}/${company.id}`);
    },
  );
  return router;
}

export function drugBatchesRouter(): Router {
  const router = Router();
  router.get("/batches", requirePermission(PERMISSIONS.PHARMACY_READ), async (_req, res) => {
    ok(res, await listDrugBatches());
  });
  return router;
}

export function bedsOccupancyRouter(): Router {
  const router = Router();
  router.get("/occupancy", requirePermission(PERMISSIONS.INPATIENT_READ), async (_req, res) => {
    ok(res, await bedOccupancy());
  });
  return router;
}