/**
 * Online payment gateway — the adapter seam.
 *
 * Two providers ship (Paystack, Moniepoint). Everything provider-specific lives
 * behind this interface so the service, the routes and the tests never learn a
 * provider's wire format: they speak `InitiateInput`, `InitiateResult` and
 * `WebhookEvent`.
 *
 * ## Where the secret lives
 *
 * Keys are read from the environment by the adapter factories
 * (`gateways/index.ts`), never from `Facility.settings`, never from the request.
 * A facility chooses *which* provider is active; the deployment owns the keys.
 *
 * ## Signatures are checked against the raw bytes
 *
 * Both providers sign the exact request body, so `parseWebhook` takes the raw
 * `Buffer` the JSON parser stashed (`rawBodyOf`), not the re-serialised object.
 * Re-serialising turns a valid signature into an invalid one the moment a key is
 * reordered.
 */
import type { PaymentProvider } from "../schemas.js";

/** Money is passed in major units (Naira); an adapter scales to the provider's. */
export interface InitiateInput {
  reference: string;
  amount: number;
  currency: string;
  email: string;
  callbackUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface InitiateResult {
  providerTransactionId: string | null;
  authorizationUrl: string;
  accessCode: string | null;
  /** The provider's raw success payload, stored for dispute resolution. */
  raw: unknown;
}

/** The subset of a provider callback the settlement path acts on. */
export interface WebhookEvent {
  /** Our reference, echoed back. Settlement matches on exactly this. */
  reference: string;
  providerTransactionId: string | null;
  outcome: "succeeded" | "failed" | "pending" | "abandoned";
  amount: number;
  currency: string | null;
  channel: string | null;
  gatewayResponse: string | null;
  failureReason: string | null;
  raw: unknown;
}

export interface WebhookInput {
  rawBody: Buffer;
  headers: Record<string, string | undefined>;
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  initiate(input: InitiateInput): Promise<InitiateResult>;
  /**
   * Verifies the signature and parses the callback.
   *
   * Returns `null` when the signature is missing or wrong — a caller must treat
   * that as "reject", never "ignore". The outcome is the provider's own verdict;
   * an unrecognised event type maps to `pending` so an unknown callback is a
   * harmless no-op rather than a false settlement.
   */
  parseWebhook(input: WebhookInput): WebhookEvent | null;
}

/** Raised when a provider rejects an initiate call; the service maps it to 502. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly details: { provider: PaymentProvider; status?: number },
  ) {
    super(message);
    this.name = "GatewayError";
  }
}
