/**
 * Gateway registry — the one place a provider name becomes an adapter.
 *
 * The factories read the deployment's keys from `env` and hand back a
 * `PaymentGateway`. Nothing else in the module knows a base URL or a signing
 * scheme. A provider whose key is absent is simply not configured: selecting it
 * raises before any network call, and the service turns that into a 502 rather
 * than pretending a checkout started.
 */
import { env } from "../../../config/env.js";
import { createMoniepointGateway } from "./moniepoint.js";
import { createPaystackGateway } from "./paystack.js";
import { GatewayError, type PaymentGateway } from "./types.js";
import type { PaymentProvider } from "../schemas.js";

export { GatewayError } from "./types.js";
export type {
  InitiateInput,
  InitiateResult,
  PaymentGateway,
  WebhookEvent,
  WebhookInput,
} from "./types.js";

/** True when the deployment has switched the online-gateway endpoints on. */
export function gatewayEnabled(): boolean {
  return env.PAYMENTS_GATEWAY_ENABLED;
}

/** Builds the adapter for `provider`, or throws if its credentials are absent. */
export function getGateway(provider: PaymentProvider): PaymentGateway {
  if (provider === "Paystack") {
    const secretKey = env.PAYSTACK_SECRET_KEY;
    if (secretKey === undefined || secretKey.length === 0) {
      throw new GatewayError("Paystack is not configured on this deployment.", {
        provider: "Paystack",
      });
    }
    return createPaystackGateway({
      baseUrl: env.PAYSTACK_BASE_URL,
      secretKey,
      webhookSecret: env.PAYSTACK_WEBHOOK_SECRET ?? secretKey,
      defaultCurrency: env.PAYMENTS_CURRENCY,
    });
  }

  const secretKey = env.MONIEPOINT_SECRET_KEY;
  if (secretKey === undefined || secretKey.length === 0) {
    throw new GatewayError("Moniepoint is not configured on this deployment.", {
      provider: "Moniepoint",
    });
  }
  return createMoniepointGateway({
    baseUrl: env.MONIEPOINT_BASE_URL,
    secretKey,
    webhookSecret: env.MONIEPOINT_WEBHOOK_SECRET ?? secretKey,
    defaultCurrency: env.PAYMENTS_CURRENCY,
  });
}
