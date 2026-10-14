/**
 * Payments — wire schemas.
 *
 * Two surfaces share the `/payments` prefix:
 *
 *   POST /payments                     — record a manual payment against an invoice
 *   GET  /payments                     — list recorded payments
 *   POST /payments/gateway/initiate    — start an online checkout
 *   POST /payments/gateway/webhook/:p  — provider callback (public, signed)
 *   GET  /payments/gateway/settings    — the facility's active gateway
 *   PUT  /payments/gateway/settings    — choose the active gateway
 *
 * Bodies are `.strict()` and queries `.strip()`. Money on the wire is a number in
 * major units (Naira), matching every other billing read; the adapters convert to
 * the provider's minor units.
 *
 * An invoice is referenced by whatever the caller has: its UUID or its
 * `invoiceNumber` (ADR-004's accept-either rule). The service tells them apart —
 * a UUID parses as one, anything else is treated as a number.
 */
import { z } from "zod";

/* ---------------------------------------------------------------- helpers */

/** The two online providers. Mirrors the `PaymentProvider` Prisma enum. */
export const paymentProviderSchema = z.enum(["Paystack", "Moniepoint"]);
export type PaymentProvider = z.infer<typeof paymentProviderSchema>;

/** An invoice reference: a UUID, or a business number such as `INV-2016-0001`. */
const invoiceRefSchema = z.union([z.uuid(), z.string().trim().min(1).max(40)]);
const moneyAmountSchema = z
  .coerce.number()
  .positive()
  .max(1_000_000_000_000)
  .refine((amount) => Number.isSafeInteger(Math.round(amount * 100)), "amount is too large")
  .refine(
    (amount) => Math.abs(amount * 100 - Math.round(amount * 100)) < 0.000001,
    "amount may have at most two decimal places",
  );

/* -------------------------------------------------------- manual payment */

const paymentAllocationSchema = z
  .object({
    invoiceId: invoiceRefSchema,
    amount: moneyAmountSchema,
  })
  .strict();

export const recordPaymentSchema = z
  .object({
    /** Legacy/single-invoice form. Multi-invoice receipts use allocations. */
    invoiceId: invoiceRefSchema.optional(),
    allocations: z.array(paymentAllocationSchema).min(1).max(50).optional(),
    amount: moneyAmountSchema,
    /** Cash, Card, Transfer, POS, Insurance settlement — free text. */
    method: z.string().trim().min(1).max(40),
    reference: z.string().trim().max(80).nullable().optional(),
    receivedAt: z.coerce.date().optional(),
  })
  .strict()
  .refine((value) => (value.invoiceId === undefined) !== (value.allocations === undefined), {
    message: "supply either invoiceId or allocations",
  });
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

export const listPaymentsQuerySchema = z
  .object({
    invoice: invoiceRefSchema.optional(),
    patient: z.string().trim().min(1).max(72).optional(),
    take: z.coerce.number().int().min(1).max(500).optional(),
  })
  .strip();
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

/* -------------------------------------------------------- gateway initiate */

export const initiateGatewaySchema = z
  .object({
    invoiceId: z.uuid(),
    /** Defaults to the invoice's outstanding balance. */
    amount: moneyAmountSchema.optional(),
    email: z.string().trim().email(),
    /** Overrides the facility's active provider for this one attempt. */
    provider: paymentProviderSchema.optional(),
    callbackUrl: z.string().url().max(500).optional(),
  })
  .strict();
export type InitiateGatewayInput = z.infer<typeof initiateGatewaySchema>;

/* -------------------------------------------------------- gateway settings */

export const updateGatewaySettingsSchema = z
  .object({
    /** `null` disables online collection for the facility. */
    activeProvider: paymentProviderSchema.nullable(),
  })
  .strict();
export type UpdateGatewaySettingsInput = z.infer<typeof updateGatewaySettingsSchema>;

/** `:provider` on the webhook path — an unknown value is a 422, not a 404. */
export const gatewayProviderParam = z.object({ provider: paymentProviderSchema }).strict();

/* --------------------------------------------------------- response shapes */

export interface PaymentWire {
  id: string;
  /** Null when this receipt was split across multiple invoices. */
  invoiceNumber: string | null;
  allocations: Array<{ invoiceNumber: string; amount: number }>;
  patientEmrId: string;
  patientName: string;
  amount: number;
  method: string;
  reference: string | null;
  receivedAt: string;
  reversedAt: string | null;
}

export interface GatewaySettingsWire {
  /** `null` when the facility has not chosen a provider. */
  activeProvider: PaymentProvider | null;
  /** The deployment master switch (`PAYMENTS_GATEWAY_ENABLED`). */
  enabled: boolean;
}

export interface GatewayInitiateWire {
  transactionId: string;
  provider: PaymentProvider;
  reference: string;
  authorizationUrl: string;
  accessCode: string | null;
  amount: number;
  currency: string;
  status: string;
}

export interface WebhookAckWire {
  received: boolean;
  /** False when the callback matched no known attempt (a safe no-op). */
  matched: boolean;
}
