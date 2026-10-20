import { Router, type Request } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { normaliseIp } from "../../http/middleware/audit.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { currentContext } from "../../http/middleware/request-context.js";
import {
  requireAnyPermission,
  requirePermission,
} from "../../http/middleware/require-permission.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import * as service from "./service.js";
import {
  bloodUnitIdParam,
  createTransfusionRequestSchema,
  crossMatchSchema,
  issueTransfusionSchema,
  listBloodUnitsQuerySchema,
  listTransfusionRequestsQuerySchema,
  registerBloodUnitSchema,
  transfusionRequestIdParam,
  updateBloodUnitSchema,
} from "./schemas.js";

function facts(req: Request): service.BloodBankRequestContext {
  const ip = req.ip === undefined ? undefined : normaliseIp(req.ip);
  const userAgent = req.get("user-agent");
  return {
    requestId: currentContext()?.requestId ?? "n/a",
    ...(ip !== undefined ? { ipAddress: ip } : {}),
    ...(userAgent !== undefined ? { userAgent } : {}),
  };
}

export function bloodBankRouter(): Router {
  const router = Router();

  /* ------------------------------------------------------------- units */

  router.get(
    "/units",
    requirePermission(PERMISSIONS.LAB_READ),
    validate({ query: listBloodUnitsQuerySchema }),
    async (req, res) => {
      ok(res, await service.getInventory(listBloodUnitsQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/units",
    requirePermission(PERMISSIONS.LAB_WRITE),
    requireJsonBody,
    validate({ body: registerBloodUnitSchema }),
    async (req, res) => {
      created(res, await service.registerUnit(registerBloodUnitSchema.parse(req.body), facts(req)));
    },
  );

  router.patch(
    "/units/:id",
    requirePermission(PERMISSIONS.LAB_WRITE),
    requireJsonBody,
    validate({ params: bloodUnitIdParam, body: updateBloodUnitSchema }),
    async (req, res) => {
      const { id } = bloodUnitIdParam.parse(req.params);
      ok(res, await service.updateUnit(id, updateBloodUnitSchema.parse(req.body), facts(req)));
    },
  );

  /* ---------------------------------------------------------- requests */

  router.get(
    "/requests",
    requireAnyPermission(
      PERMISSIONS.LAB_READ,
      PERMISSIONS.INPATIENT_READ,
      PERMISSIONS.PROCEDURES_READ,
      PERMISSIONS.ENCOUNTERS_READ,
    ),
    validate({ query: listTransfusionRequestsQuerySchema }),
    async (req, res) => {
      ok(res, await service.listRequests(listTransfusionRequestsQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/requests",
    requireAnyPermission(
      PERMISSIONS.LAB_WRITE,
      PERMISSIONS.INPATIENT_WRITE,
      PERMISSIONS.PROCEDURES_WRITE,
      PERMISSIONS.ENCOUNTERS_WRITE,
    ),
    requireJsonBody,
    validate({ body: createTransfusionRequestSchema }),
    async (req, res) => {
      created(
        res,
        await service.createRequest(createTransfusionRequestSchema.parse(req.body), facts(req)),
      );
    },
  );

  router.post(
    "/requests/:id/cross-match",
    requirePermission(PERMISSIONS.LAB_WRITE),
    requireJsonBody,
    validate({ params: transfusionRequestIdParam, body: crossMatchSchema }),
    async (req, res) => {
      const { id } = transfusionRequestIdParam.parse(req.params);
      ok(res, await service.crossMatch(id, crossMatchSchema.parse(req.body), facts(req)));
    },
  );

  router.post(
    "/requests/:id/issue",
    requirePermission(PERMISSIONS.LAB_WRITE),
    requireJsonBody,
    validate({ params: transfusionRequestIdParam, body: issueTransfusionSchema }),
    async (req, res) => {
      const { id } = transfusionRequestIdParam.parse(req.params);
      ok(res, await service.issueUnits(id, issueTransfusionSchema.parse(req.body), facts(req)));
    },
  );

  /* ------------------------------------------------ patient history */

  router.get(
    "/patient/:patientId",
    requireAnyPermission(
      PERMISSIONS.PATIENTS_READ,
      PERMISSIONS.LAB_READ,
      PERMISSIONS.INPATIENT_READ,
    ),
    async (req, res) => {
      const patientId = String(req.params.patientId);
      ok(res, await service.getPatientTransfusionSummary(patientId));
    },
  );

  return router;
}
