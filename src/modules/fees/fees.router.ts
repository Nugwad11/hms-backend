/**
 * Fees router — `GET|POST|PATCH|DELETE /api/v1/fees`.
 *
 * Mounted inside the authenticated group, so `authenticate` + `requireTenant`
 * have already run and every handler may assume an actor with a facility. Each
 * route states its own permission (A ADR-005 layer one).
 *
 *   `billing:read`  — listing the price list & assignments
 *   `billing:write` — adding, editing, removing items & updating core assignments
 */
import { Router, type Request } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { normaliseIp } from "../../http/middleware/audit.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { validate } from "../../http/middleware/validate.js";
import { created, noContent, ok } from "../../http/response.js";
import * as service from "./service.js";
import {
  createFeeItemSchema,
  feeItemIdParam,
  listFeeItemsQuerySchema,
  updateFeeAssignmentsSchema,
  updateFeeItemSchema,
} from "./schemas.js";

/** The request facts the service records on the audit row. */
function facts(req: Request): service.FeesRequestContext {
  return service.contextFromRequest({
    requestId: currentContext()?.requestId ?? "n/a",
    ip: req.ip === undefined ? undefined : normaliseIp(req.ip),
    userAgent: req.get("user-agent"),
  });
}

export function feesRouter(): Router {
  const router = Router();

  /* ------------------------------------------------ core fee assignments */

  router.get(
    "/assignments",
    requirePermission(PERMISSIONS.BILLING_READ),
    async (_req, res) => {
      ok(res, await service.getFeeAssignments());
    },
  );

  router.put(
    "/assignments",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: updateFeeAssignmentsSchema }),
    async (req, res) => {
      ok(res, await service.updateFeeAssignments(updateFeeAssignmentsSchema.parse(req.body), facts(req)));
    },
  );

  router.patch(
    "/assignments",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: updateFeeAssignmentsSchema }),
    async (req, res) => {
      ok(res, await service.updateFeeAssignments(updateFeeAssignmentsSchema.parse(req.body), facts(req)));
    },
  );

  /* ------------------------------------------------ master price catalogue */

  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: listFeeItemsQuerySchema }),
    async (req, res) => {
      ok(res, await service.listFeeItems(listFeeItemsQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: createFeeItemSchema }),
    async (req, res) => {
      const item = await service.createFeeItem(createFeeItemSchema.parse(req.body), facts(req));
      created(res, item, `${req.baseUrl}/${item.id}`);
    },
  );

  router.patch(
    "/:id",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ params: feeItemIdParam, body: updateFeeItemSchema }),
    async (req, res) => {
      const { id } = feeItemIdParam.parse(req.params);
      ok(res, await service.updateFeeItem(id, updateFeeItemSchema.parse(req.body), facts(req)));
    },
  );

  router.delete(
    "/:id",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    validate({ params: feeItemIdParam }),
    async (req, res) => {
      const { id } = feeItemIdParam.parse(req.params);
      await service.deleteFeeItem(id, facts(req));
      noContent(res);
    },
  );

  return router;
}
