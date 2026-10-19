/**
 * Pharmacy routers — two paths, one permission.
 *
 * §1.2's pharmacy read surface ships as per-path router factories so
 * `router.ts` mounts each explicitly:
 *
 *   GET /api/v1/prescriptions — the prescription list, `?patient=`
 *   GET /api/v1/drugs         — the active drug catalogue
 *
 * The group mount applies `authenticate` + `requireTenant`; each route then
 * demands `pharmacy:read`.
 *
 * ## The `/drugs` co-mount
 *
 * `directory`'s `drugBatchesRouter()` already registers `GET /drugs/batches`
 * under `/drugs`. This module's `drugsRouter()` registers `GET /drugs` under
 * the same prefix; `router.ts` mounts both, and `recordRoutes` merges the two
 * registrations so the `Allow` header stays correct — the same layout the
 * inpatient module uses to share `/beds`. Directory's batches route is **not**
 * absorbed here; that handover is recorded in `BUILD_STATUS.md`.
 *
 * **Deliberately not here:** every write verb. `pharmacy:write`,
 * `pharmacy:administer`-style dispense and stock verbs guard nothing yet:
 * filling a prescription writes `prescriptions.state`, the cost / bill stamps
 * **and** a FEFO `drug_stock_moves` ledger entry together — a half-wired verb
 * is worse than an absent one. The frontend never sends `?state=`: the
 * pharmacy page's tabs filter the full list client-side.
 */
import { Router } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { createPrescription, listDrugs, listPrescriptions } from "./service.js";
import { createPrescriptionSchema, prescriptionsQuerySchema } from "./schemas.js";

/** `GET /api/v1/prescriptions` — optional `?patient=` (EMR id or patient UUID). */
export function prescriptionsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.PHARMACY_READ),
    validate({ query: prescriptionsQuerySchema }),
    async (req, res) => {
      ok(res, await listPrescriptions(prescriptionsQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.PHARMACY_WRITE),
    validate({ body: createPrescriptionSchema }),
    async (req, res) => {
      const prescription = await createPrescription(createPrescriptionSchema.parse(req.body));
      created(res, prescription, `${req.baseUrl}/${prescription.id}`);
    },
  );
  return router;
}

/** `GET /api/v1/drugs` — the active drug catalogue, co-mounted with `/drugs/batches`. */
export function drugsRouter(): Router {
  const router = Router();
  router.get("/", requirePermission(PERMISSIONS.PHARMACY_READ), async (_req, res) => {
    ok(res, await listDrugs());
  });
  return router;
}