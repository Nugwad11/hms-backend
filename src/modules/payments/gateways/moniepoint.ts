/**
 * Moniepoint adapter.
 *
 * Moniepoint's collections API takes an amount in the minor unit (kobo) and
 * returns a `checkoutUrl` the patient is redirected to, confirming the outcome
 * with a `payment.successful` / `payment.failed` webhook. The reference we send
 * is echoed on the callback and is what settlement matches on.
 *
 * Webhooks are signed with HMAC-SHA256 over the raw body using the account
 * secret, carried in `x-moniepoint-signature` (hex). A dedicated webhook secret
 * may be configured to rotate signing keys independently of the API key.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import type {
  InitiateInput,
  InitiateResult,
  PaymentGateway,
  WebhookEvent,
  WebhookInput,
} from "./types.js";
import { GatewayError } from "./types.js";

export interface MoniepointConfig {
  baseUrl: string;
  secretKey: string;
  webhookSecret: string;
  defaultCurrency: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function scaleToMinor(amount: number): number {
  return Math.round(amount * 100);
}

function scaleFromMinor(amount: unknown): number {
  return typeof amount === "number" ? amount / 100 : 0;
}

interface MoniepointInitEnvelope {
  success?: boolean;
  message?: string;
  data?: { transactionReference?: string; checkoutUrl?: string; accessCode?: string };
}

interface MoniepointWebhookBody {
  event?: string;
  data?: {
    reference?: string;
    transactionReference?: string;
    amount?: number;
    currency?: string;
    channel?: string;
    message?: string;
  };
}

export function createMoniepointGateway(config: MoniepointConfig): PaymentGateway {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    provider: "Moniepoint",

    async initiate(input: InitiateInput): Promise<InitiateResult> {
      const body = {
        amount: scaleToMinor(input.amount),
        currency: input.currency || config.defaultCurrency,
        reference: input.reference,
        customer: { email: input.email },
        ...(input.callbackUrl === undefined ? {} : { redirectUrl: input.callbackUrl }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      };

      let response: Response;
      try {
        response = await fetch(`${config.baseUrl}/v1/collections`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.secretKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new GatewayError("The payment provider could not be reached.", {
          provider: "Moniepoint",
        });
      }

      const envelope = (await response.json().catch(() => ({}))) as MoniepointInitEnvelope;
      const authorizationUrl = envelope.data?.checkoutUrl;
      if (!response.ok || envelope.success !== true || typeof authorizationUrl !== "string") {
        throw new GatewayError(envelope.message ?? "The payment provider rejected the request.", {
          provider: "Moniepoint",
          status: response.status,
        });
      }

      return {
        providerTransactionId: envelope.data?.transactionReference ?? null,
        authorizationUrl,
        accessCode: envelope.data?.accessCode ?? null,
        raw: envelope,
      };
    },

    parseWebhook({ rawBody, headers }: WebhookInput): WebhookEvent | null {
      const signature = headers["x-moniepoint-signature"];
      if (signature === undefined) return null;

      const expected = createHmac("sha256", config.webhookSecret).update(rawBody).digest("hex");
      const provided = Buffer.from(signature, "utf8");
      const computed = Buffer.from(expected, "utf8");
      if (provided.length !== computed.length || !timingSafeEqual(provided, computed)) return null;

      let body: MoniepointWebhookBody;
      try {
        body = JSON.parse(rawBody.toString("utf8")) as MoniepointWebhookBody;
      } catch {
        return null;
      }

      const reference = body.data?.reference ?? body.data?.transactionReference;
      if (typeof reference !== "string" || reference.length === 0) return null;

      const outcome: WebhookEvent["outcome"] =
        body.event === "payment.successful"
          ? "succeeded"
          : body.event === "payment.failed"
            ? "failed"
            : "pending";

      return {
        reference,
        providerTransactionId: body.data?.transactionReference ?? null,
        outcome,
        amount: scaleFromMinor(body.data?.amount),
        currency: body.data?.currency ?? null,
        channel: body.data?.channel ?? null,
        gatewayResponse: body.data?.message ?? null,
        failureReason: body.event === "payment.failed" ? (body.data?.message ?? null) : null,
        raw: body,
      };
    },
  };
}
