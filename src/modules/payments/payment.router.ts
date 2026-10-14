/**
 * Payments router — two mounts, one prefix.
 *
 *   authenticated  `/payments`
 *     GET  /                        billing:read            — the payment ledger
 *     POST /                        billing:write           — record a manual payment
 *     POST /gateway/initiate        billing:write           — start an online checkout
 *     GET  /gateway/settings        billing:manage_gateway  — read the active gateway
 *     PUT  /gateway/settings        billing:manage_gateway  — choose the active gateway
 *
 *   public         `/payments/gateway/webhook`
 *     POST /:provider               signed by the provider — no bearer token
 *
 * The webhook lives in the public group because a provider holds no access
 * token. Its only credential is the HMAC signature over the raw body, verified by
 * the adapter before the payload is trusted.
 */
import { Router, type Request } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { normaliseIp } from "../../http/middleware/audit.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { rawBodyOf } from "../../http/middleware/security.js";
import * as service from "./service.js";
import {
  gatewayProviderParam,
  initiateGatewaySchema,
  listPaymentsQuerySchema,
  recordPaymentSchema,
  updateGatewaySettingsSchema,
} from "./schemas.js";

function facts(req: Request): service.PaymentsRequestContext {
  return service.contextFromRequest({
    requestId: currentContext()?.requestId ?? "n/a",
    ip: req.ip === undefined ? undefined : normaliseIp(req.ip),
    userAgent: req.get("user-agent"),
  });
}

/** Authenticated `/payments` surface. */
export function paymentsRouter(): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: listPaymentsQuerySchema }),
    async (req, res) => {
      ok(res, await service.listPayments(listPaymentsQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: recordPaymentSchema }),
    async (req, res) => {
      const payment = await service.recordPayment(recordPaymentSchema.parse(req.body), facts(req));
      created(res, payment, `${req.baseUrl}/${payment.id}`);
    },
  );

  router.post(
    "/gateway/initiate",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: initiateGatewaySchema }),
    async (req, res) => {
      const initiated = await service.initiateGateway(
        initiateGatewaySchema.parse(req.body),
        facts(req),
      );
      created(res, initiated, `${req.baseUrl}/gateway/transactions/${initiated.transactionId}`);
    },
  );

  router.get(
    "/gateway/settings",
    requirePermission(PERMISSIONS.BILLING_READ),
    async (_req, res) => {
      ok(res, await service.getGatewaySettings());
    },
  );

  router.put(
    "/gateway/settings",
    requirePermission(PERMISSIONS.BILLING_MANAGE_GATEWAY),
    requireJsonBody,
    validate({ body: updateGatewaySettingsSchema }),
    async (req, res) => {
      ok(
        res,
        await service.updateGatewaySettings(
          updateGatewaySettingsSchema.parse(req.body),
          facts(req),
        ),
      );
    },
  );

  return router;
}

/** Public `/payments/gateway/webhook` surface — one path, signed by the provider. */
export function paymentWebhookRouter(): Router {
  const router = Router();

  router.post("/:provider", validate({ params: gatewayProviderParam }), async (req, res) => {
    const { provider } = gatewayProviderParam.parse(req.params);
    const rawBody = rawBodyOf(req) ?? Buffer.from(JSON.stringify(req.body ?? {}), "utf8");
    const headers = {
      "x-paystack-signature": req.get("x-paystack-signature"),
      "x-moniepoint-signature": req.get("x-moniepoint-signature"),
    };
    ok(res, await service.handleWebhook(provider, rawBody, headers));
  });

  return router;
}
