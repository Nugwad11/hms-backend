/**
 * Paystack adapter.
 *
 * Paystack's charge API returns a hosted checkout URL from
 * `POST /transaction/initialize`; the patient pays there and Paystack confirms
 * with a `charge.success` webhook. Amounts travel in the minor unit (kobo), so
 * every value is scaled by 100 on the way out and back.
 *
 * Webhooks are signed with HMAC-SHA512 over the raw body using the account
 * secret, carried in `x-paystack-signature` (hex). The account secret doubles as
 * the signing key unless a dedicated webhook secret is configured.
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

export interface PaystackConfig {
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

interface PaystackInitEnvelope {
  status: boolean;
  message?: string;
  data?: { authorization_url?: string; access_code?: string; reference?: string };
}

interface PaystackWebhookBody {
  event?: string;
  data?: {
    reference?: string;
    id?: number | string;
    status?: string;
    amount?: number;
    currency?: string;
    channel?: string;
    gateway_response?: string;
  };
}

export function createPaystackGateway(config: PaystackConfig): PaymentGateway {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    provider: "Paystack",

    async initiate(input: InitiateInput): Promise<InitiateResult> {
      const body = {
        email: input.email,
        amount: scaleToMinor(input.amount),
        currency: input.currency || config.defaultCurrency,
        reference: input.reference,
        ...(input.callbackUrl === undefined ? {} : { callback_url: input.callbackUrl }),
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      };

      let response: Response;
      try {
        response = await fetch(`${config.baseUrl}/transaction/initialize`, {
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
          provider: "Paystack",
        });
      }

      const envelope = (await response.json().catch(() => ({}))) as PaystackInitEnvelope;
      const authorizationUrl = envelope.data?.authorization_url;
      if (!response.ok || envelope.status !== true || typeof authorizationUrl !== "string") {
        throw new GatewayError(envelope.message ?? "The payment provider rejected the request.", {
          provider: "Paystack",
          status: response.status,
        });
      }

      return {
        providerTransactionId: envelope.data?.reference ?? null,
        authorizationUrl,
        accessCode: envelope.data?.access_code ?? null,
        raw: envelope,
      };
    },

    parseWebhook({ rawBody, headers }: WebhookInput): WebhookEvent | null {
      const signature = headers["x-paystack-signature"];
      if (signature === undefined) return null;

      const expected = createHmac("sha512", config.webhookSecret).update(rawBody).digest("hex");
      const provided = Buffer.from(signature, "utf8");
      const computed = Buffer.from(expected, "utf8");
      if (provided.length !== computed.length || !timingSafeEqual(provided, computed)) return null;

      let body: PaystackWebhookBody;
      try {
        body = JSON.parse(rawBody.toString("utf8")) as PaystackWebhookBody;
      } catch {
        return null;
      }

      const reference = body.data?.reference;
      if (typeof reference !== "string" || reference.length === 0) return null;

      const outcome: WebhookEvent["outcome"] =
        body.event === "charge.success"
          ? "succeeded"
          : body.event === "charge.failed"
            ? "failed"
            : "pending";

      return {
        reference,
        providerTransactionId:
          body.data?.id === undefined ? null : String(body.data.id),
        outcome,
        amount: scaleFromMinor(body.data?.amount),
        currency: body.data?.currency ?? null,
        channel: body.data?.channel ?? null,
        gatewayResponse: body.data?.gateway_response ?? null,
        failureReason: body.event === "charge.failed" ? (body.data?.gateway_response ?? null) : null,
        raw: body,
      };
    },
  };
}
