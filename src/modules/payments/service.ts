/**
 * Payments — service. Permissions, tenancy and settlement live here.
 *
 * ## Two ways money arrives
 *
 *   1. **Manual.** `recordPayment` writes a `Payment` row and moves the
 *      invoice's `amountPaid`/`balance` in the same transaction. This is the
 *      cash-desk path and the only one the ledger cares about: reporting reads
 *      `Payment`, never the gateway.
 *   2. **Online.** `initiateGateway` starts a provider checkout and records a
 *      `PaymentTransaction`; the provider's later callback (`handleWebhook`)
 *      confirms it and — on success — writes the same `Payment` row a manual
 *      entry would. The two channels converge on one ledger.
 *
 * ## The facility's active gateway
 *
 * Which provider a facility collects through is a small JSON block on
 * `Facility.settings` (`settings.payments`). The *keys* are deployment secrets
 * in `env`; a facility chooses, it does not configure.
 *
 * ## The webhook is unauthenticated, so the reference carries the tenant
 *
 * A provider has no bearer token, so the callback cannot use the request's
 * ambient facility. The reference we generate is `<facilityId>_<random>`, and the
 * callback parses the facility back out of it to open the right tenant scope. A
 * reference that names a facility with no matching attempt is a no-op, so a
 * forged reference can probe nothing — settlement still requires a row that
 * actually exists, and the signature gate runs first.
 */
import { Prisma } from "@prisma/client";

import { PERMISSIONS } from "../../config/constants.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import {
  getContext,
  requireActor,
  runWithContext,
  type RequestContext,
} from "../../platform/db/request-context.js";
import {
  withReadTransaction,
  withTenantTransaction,
  type Tx,
} from "../../platform/db/transaction.js";
import {
  AppError,
  NotFoundError,
  UnauthorizedError,
  UnprocessableError,
} from "../../platform/errors/index.js";
import { isUuid, newId } from "../../shared/ids.js";
import { gatewayEnabled, getGateway, GatewayError } from "./gateways/index.js";
import * as repo from "./repository.js";
import type {
  GatewayInitiateWire,
  GatewaySettingsWire,
  InitiateGatewayInput,
  ListPaymentsQuery,
  PaymentProvider,
  PaymentWire,
  RecordPaymentInput,
  UpdateGatewaySettingsInput,
  WebhookAckWire,
} from "./schemas.js";

const P = PERMISSIONS;

/** Patient EMR ids are `EMR/YY/MM/NNNN`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/* ----------------------------------------------------------------- context */

export interface PaymentsRequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export function contextFromRequest(input: {
  requestId: string;
  ip?: string | undefined;
  userAgent?: string | undefined;
}): PaymentsRequestContext {
  return {
    requestId: input.requestId,
    ipAddress: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  };
}

/** A local copy of the scoped-transaction helper the other modules carry (§4.3). */
function withFacility<T>(
  facilityId: string,
  fn: (tx: Tx) => Promise<T>,
  isolationLevel?: Prisma.TransactionIsolationLevel,
): Promise<T> {
  const ambient = getContext();
  const actor =
    ambient?.actor !== undefined && ambient.actor.facilityId === facilityId
      ? ambient.actor
      : undefined;
  const scoped: RequestContext = {
    requestId: ambient?.requestId ?? "n/a",
    startedAt: ambient?.startedAt ?? Date.now(),
    facilityId,
    ...(ambient?.tags === undefined ? {} : { tags: ambient.tags }),
    ...(actor === undefined ? {} : { actor }),
  };
  return runWithContext(scoped, () =>
    withTenantTransaction(fn, {
      facilityId,
      ...(isolationLevel === undefined ? {} : { isolationLevel }),
    }),
  );
}

function auditMeta(ctx: PaymentsRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    ...(ctx.ipAddress === null ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null ? {} : { userAgent: ctx.userAgent }),
  };
}

/* ---------------------------------------------------------------- helpers */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Money is a number in major units; keep two decimals for the ledger. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toMoney(value: repo.MoneyValue): number {
  return typeof value === "number" ? value : value.toNumber();
}

function patientScope(patient: string | undefined): {
  patientId?: string;
  patient?: { emrId: string; deletedAt: null };
} {
  if (patient === undefined) return {};
  return PATIENT_EMR_ID.test(patient)
    ? { patient: { emrId: patient, deletedAt: null } }
    : { patientId: patient };
}

/* -------------------------------------------------- facility settings reads */

function readPaymentSettings(settings: unknown): {
  activeProvider: PaymentProvider | null;
} {
  const root = isRecord(settings) ? settings : {};
  const payments = isRecord(root["payments"]) ? root["payments"] : {};
  const provider = payments["activeProvider"];
  return {
    activeProvider: provider === "Paystack" || provider === "Moniepoint" ? provider : null,
  };
}

function mergePaymentSettings(
  settings: unknown,
  next: { activeProvider: PaymentProvider | null },
): Prisma.InputJsonValue {
  const root = isRecord(settings) ? { ...settings } : {};
  const payments = isRecord(root["payments"]) ? { ...root["payments"] } : {};
  payments["activeProvider"] = next.activeProvider;
  root["payments"] = payments;
  return root as Prisma.InputJsonValue;
}

/* ---------------------------------------------------------------- mapping */

function paymentToWire(row: repo.PaymentRow): PaymentWire {
  return {
    id: row.id,
    invoiceNumber: row.invoice?.invoiceNumber ?? null,
    allocations: row.allocations.map((allocation) => ({
      invoiceNumber: allocation.invoice.invoiceNumber,
      amount: toMoney(allocation.amount),
    })),
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    amount: toMoney(row.amount),
    method: row.method,
    reference: row.reference,
    receivedAt: row.receivedAt.toISOString(),
    reversedAt: row.reversedAt?.toISOString() ?? null,
  };
}

function initiateToWire(row: repo.PaymentTransactionRow): GatewayInitiateWire {
  return {
    transactionId: row.id,
    provider: row.provider as PaymentProvider,
    reference: row.providerReference,
    authorizationUrl: row.authorizationUrl ?? "",
    accessCode: row.accessCode,
    amount: toMoney(row.amount),
    currency: row.currency,
    status: row.status,
  };
}

/** Maps an adapter failure onto a 502; anything else is re-thrown unchanged. */
function toGatewayFailure(error: unknown): never {
  if (error instanceof GatewayError) {
    throw new AppError("The payment provider is unavailable.", 502, {
      code: "payment_gateway_error",
      details: { provider: error.details.provider },
    });
  }
  throw error;
}

/* ------------------------------------------------------------ use-cases */

/* ---- manual payment ---- */

export function recordPayment(
  input: RecordPaymentInput,
  ctx: PaymentsRequestContext,
): Promise<PaymentWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);
  return withFacility(
    actor.facilityId,
    async (tx) => {
      const amount = round2(input.amount);
      const requested =
        input.allocations ??
        (input.invoiceId === undefined ? [] : [{ invoiceId: input.invoiceId, amount }]);
      if (requested.length === 0) {
        throw new UnprocessableError("At least one invoice allocation is required.");
      }
      const totalCents = Math.round(amount * 100);
      const allocationCents = requested.reduce(
        (sum, allocation) => sum + Math.round(round2(allocation.amount) * 100),
        0,
      );
      if (allocationCents !== totalCents) {
        throw new UnprocessableError("Payment allocations must equal the payment amount.", {
          details: { amount, allocated: allocationCents / 100 },
        });
      }

      const invoices = new Map<string, { invoice: repo.InvoiceForPayment; amount: number }>();
      for (const allocation of requested) {
        const invoice = isUuid(allocation.invoiceId)
          ? await repo.findInvoiceById(tx, actor.facilityId, allocation.invoiceId)
          : await repo.findInvoiceByNumber(tx, actor.facilityId, allocation.invoiceId);
        if (invoice === null) throw new NotFoundError("Invoice", allocation.invoiceId);
        if (invoice.voidedAt !== null) {
          throw new UnprocessableError("A payment cannot be allocated to a voided invoice.", {
            details: { invoiceNumber: invoice.invoiceNumber },
          });
        }
        if (invoices.has(invoice.id)) {
          throw new UnprocessableError("An invoice may appear only once in payment allocations.", {
            details: { invoiceNumber: invoice.invoiceNumber },
          });
        }
        if (allocation.amount <= 0) {
          throw new UnprocessableError("Allocation amounts must be greater than zero.");
        }
        const outstanding = round2(toMoney(invoice.balance));
        const allocated = round2(allocation.amount);
        if (allocated > outstanding) {
          throw new UnprocessableError("An allocation exceeds its invoice's outstanding balance.", {
            details: { invoiceNumber: invoice.invoiceNumber, outstanding, amount: allocated },
          });
        }
        invoices.set(invoice.id, { invoice, amount: allocated });
      }
      const patients = new Set([...invoices.values()].map(({ invoice }) => invoice.patientId));
      if (patients.size !== 1) {
        throw new UnprocessableError(
          "All allocations for one payment must belong to the same patient.",
        );
      }

      const payment = await repo.createPayment(tx, {
        id: newId(),
        facilityId: actor.facilityId,
        invoiceId: invoices.size === 1 ? [...invoices.keys()][0]! : null,
        patientId: [...invoices.values()][0]!.invoice.patientId,
        amount,
        method: input.method,
        reference: input.reference ?? null,
        receivedById: actor.userId,
        receivedAt: input.receivedAt ?? new Date(),
      });
      for (const [invoiceId, allocation] of invoices) {
        const { invoice, amount: allocated } = allocation;
        const newPaid = round2(toMoney(invoice.amountPaid) + allocated);
        const newBalance = round2(toMoney(invoice.total) - newPaid);
        await repo.createPaymentAllocation(tx, {
          id: newId(),
          facilityId: actor.facilityId,
          paymentId: payment.id,
          invoiceId,
          amount: allocated,
        });
        await repo.updateInvoicePaid(tx, invoiceId, { amountPaid: newPaid, balance: newBalance });
      }

      await writeAudit(
        tx,
        {
          action: "billing.payment_recorded",
          entityType: "payment",
          entityId: payment.id,
          businessId: payment.reference,
          after: {
            amount,
            method: input.method,
            allocations: [...invoices.values()].map(({ invoice, amount: allocated }) => ({
              invoiceNumber: invoice.invoiceNumber,
              amount: allocated,
            })),
          },
        },
        auditMeta(ctx),
      );
      const created = await repo.findPaymentById(tx, actor.facilityId, payment.id);
      if (created === null) throw new NotFoundError("Payment", payment.id);
      return paymentToWire(created);
    },
    Prisma.TransactionIsolationLevel.Serializable,
  );
}

export function listPayments(query: ListPaymentsQuery): Promise<PaymentWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_READ);
  const where: Prisma.PaymentWhereInput = { facilityId: actor.facilityId };
  if (query.invoice !== undefined) {
    if (isUuid(query.invoice)) where.invoiceId = query.invoice;
    else where.invoice = { invoiceNumber: query.invoice };
  }
  Object.assign(where, patientScope(query.patient));
  const take = query.take ?? 100;
  return withReadTransaction(
    async (tx) => (await repo.listPayments(tx, where, take)).map(paymentToWire),
    { facilityId: actor.facilityId },
  );
}

/* ---- gateway settings ---- */

export function getGatewaySettings(): Promise<GatewaySettingsWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_READ);
  return withReadTransaction(
    async (tx) => {
      const facility = await repo.findFacilitySettings(tx, actor.facilityId);
      const parsed = readPaymentSettings(facility?.settings);
      return {
        activeProvider: parsed.activeProvider,
        enabled: gatewayEnabled(),
      };
    },
    { facilityId: actor.facilityId },
  );
}

export function updateGatewaySettings(
  input: UpdateGatewaySettingsInput,
  ctx: PaymentsRequestContext,
): Promise<GatewaySettingsWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_MANAGE_GATEWAY);
  return withFacility(actor.facilityId, async (tx) => {
    const facility = await repo.findFacilitySettings(tx, actor.facilityId);
    if (facility === null) throw new NotFoundError("Facility");

    const current = readPaymentSettings(facility.settings);
    const next = { activeProvider: input.activeProvider };
    await repo.updateFacilitySettings(
      tx,
      actor.facilityId,
      mergePaymentSettings(facility.settings, next),
    );

    await writeAudit(
      tx,
      {
        action: "billing.gateway_settings_updated",
        entityType: "facility",
        entityId: actor.facilityId,
        before: { activeProvider: current.activeProvider },
        after: { activeProvider: next.activeProvider },
      },
      auditMeta(ctx),
    );
    return { activeProvider: next.activeProvider, enabled: gatewayEnabled() };
  });
}

/* ---- gateway initiate ---- */

export function initiateGateway(
  input: InitiateGatewayInput,
  ctx: PaymentsRequestContext,
): Promise<GatewayInitiateWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);
  if (!gatewayEnabled()) {
    throw new UnprocessableError("Online payments are disabled on this deployment.");
  }
  return withFacility(actor.facilityId, async (tx) => {
    const invoice = await repo.findInvoiceById(tx, actor.facilityId, input.invoiceId);
    if (invoice === null) throw new NotFoundError("Invoice");
    if (invoice.voidedAt !== null) {
      throw new UnprocessableError("This invoice has been voided.");
    }

    const facility = await repo.findFacilitySettings(tx, actor.facilityId);
    const settings = readPaymentSettings(facility?.settings);
    const provider = input.provider ?? settings.activeProvider;
    if (provider === null) {
      throw new UnprocessableError("No online payment gateway is enabled for this facility.");
    }
    if (settings.activeProvider === null || provider !== settings.activeProvider) {
      throw new UnprocessableError("The requested gateway is not the facility's active provider.");
    }

    const balance = round2(toMoney(invoice.balance));
    const amount = round2(input.amount ?? balance);
    if (amount <= 0) {
      throw new UnprocessableError("There is nothing outstanding on this invoice.");
    }
    if (amount > balance) {
      throw new UnprocessableError("The charge exceeds the invoice's outstanding balance.", {
        details: { outstanding: balance, amount },
      });
    }

    const reference = `${actor.facilityId}_${newId()}`;
    let initiated;
    try {
      initiated = await getGateway(provider).initiate({
        reference,
        amount,
        currency: "NGN",
        email: input.email,
        ...(input.callbackUrl === undefined ? {} : { callbackUrl: input.callbackUrl }),
        metadata: { invoiceId: invoice.id, facilityId: actor.facilityId },
      });
    } catch (error) {
      return toGatewayFailure(error);
    }

    const row = await repo.createTransaction(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      invoiceId: invoice.id,
      patientId: invoice.patientId,
      provider,
      providerReference: reference,
      amount,
      currency: "NGN",
      status: "Initiated",
      authorizationUrl: initiated.authorizationUrl,
      accessCode: initiated.accessCode,
      initiatedById: actor.userId,
      metadata: initiated.raw as Prisma.InputJsonValue,
    });

    await writeAudit(
      tx,
      {
        action: "billing.gateway_payment_initiated",
        entityType: "payment_transaction",
        entityId: row.id,
        businessId: reference,
        after: { provider, amount, invoiceNumber: invoice.invoiceNumber },
      },
      auditMeta(ctx),
    );
    return initiateToWire(row);
  });
}

/* ---- gateway webhook ---- */

/** Parses the tenant out of a reference we generated (`<facilityId>_<random>`). */
function facilityFromReference(reference: string): string | undefined {
  const separator = reference.indexOf("_");
  if (separator <= 0) return undefined;
  const candidate = reference.slice(0, separator);
  return isUuid(candidate) ? candidate : undefined;
}

/** Writes the `Payment` a successful charge produces, capped at the balance. */
async function settleSucceeded(
  tx: Tx,
  facilityId: string,
  txn: repo.PaymentTransactionRow,
  event: { amount: number; raw: unknown },
): Promise<string | null> {
  if (txn.invoiceId === null) return null;
  const invoice = await repo.findInvoiceById(tx, facilityId, txn.invoiceId);
  if (invoice === null || invoice.voidedAt !== null) return null;

  const balance = round2(toMoney(invoice.balance));
  const applied = Math.min(round2(event.amount), balance);
  if (applied <= 0 || applied !== round2(event.amount)) return null;

  const newPaid = round2(toMoney(invoice.amountPaid) + applied);
  const newBalance = round2(toMoney(invoice.total) - newPaid);
  const payment = await repo.createPayment(tx, {
    id: newId(),
    facilityId,
    invoiceId: invoice.id,
    patientId: invoice.patientId,
    amount: applied,
    method: "Online",
    reference: txn.providerReference,
    receivedById: null,
    receivedAt: new Date(),
  });
  await repo.createPaymentAllocation(tx, {
    id: newId(),
    facilityId,
    paymentId: payment.id,
    invoiceId: invoice.id,
    amount: applied,
  });
  await repo.updateInvoicePaid(tx, invoice.id, { amountPaid: newPaid, balance: newBalance });
  return payment.id;
}

export async function handleWebhook(
  provider: PaymentProvider,
  rawBody: Buffer,
  headers: Record<string, string | undefined>,
): Promise<WebhookAckWire> {
  let gateway;
  try {
    gateway = getGateway(provider);
  } catch (error) {
    return toGatewayFailure(error);
  }

  const event = gateway.parseWebhook({ rawBody, headers });
  if (event === null) throw new UnauthorizedError("The gateway signature did not verify.");

  const facilityId = facilityFromReference(event.reference);
  if (facilityId === undefined) return { received: true, matched: false };

  return withFacility(facilityId, async (tx) => {
    const txn = await repo.findTransactionByReference(tx, facilityId, event.reference);
    if (txn === null || txn.provider !== provider) return { received: true, matched: false };

    // A settled attempt is terminal; a redelivered callback is a no-op.
    if (txn.status === "Succeeded" || txn.status === "Failed" || txn.status === "Abandoned") {
      return { received: true, matched: true };
    }

    const raw = event.raw as Prisma.InputJsonValue;
    if (event.outcome === "succeeded") {
      const amountMatches = round2(event.amount) === round2(toMoney(txn.amount));
      const currencyMatches =
        event.currency !== null && event.currency.toUpperCase() === txn.currency.toUpperCase();
      if (!amountMatches || !currencyMatches) {
        await repo.settleTransaction(tx, txn.id, {
          status: "Failed",
          providerTransactionId: event.providerTransactionId,
          channel: event.channel,
          gatewayResponse: event.gatewayResponse,
          failureReason: !amountMatches
            ? "The confirmed amount did not match the initiated amount."
            : "The confirmed currency did not match the initiated currency.",
          paymentId: null,
          metadata: raw,
          paidAt: null,
        });
        return { received: true, matched: true };
      }
      const paymentId = await settleSucceeded(tx, facilityId, txn, event);
      if (paymentId === null) {
        await repo.settleTransaction(tx, txn.id, {
          status: "Failed",
          providerTransactionId: event.providerTransactionId,
          channel: event.channel,
          gatewayResponse: event.gatewayResponse,
          failureReason: "The invoice balance changed before the gateway payment was settled.",
          paymentId: null,
          metadata: raw,
          paidAt: null,
        });
        return { received: true, matched: true };
      }
      await repo.settleTransaction(tx, txn.id, {
        status: "Succeeded",
        providerTransactionId: event.providerTransactionId,
        channel: event.channel,
        gatewayResponse: event.gatewayResponse,
        failureReason: null,
        paymentId,
        metadata: raw,
        paidAt: new Date(),
      });
      await writeAudit(
        tx,
        {
          action: "billing.gateway_payment_settled",
          entityType: "payment_transaction",
          entityId: txn.id,
          businessId: txn.providerReference,
          after: { status: "Succeeded", paymentId },
        },
        { requestId: "gateway-webhook" },
      );
    } else if (event.outcome === "failed") {
      await repo.settleTransaction(tx, txn.id, {
        status: "Failed",
        providerTransactionId: event.providerTransactionId,
        channel: event.channel,
        gatewayResponse: event.gatewayResponse,
        failureReason: event.failureReason,
        paymentId: null,
        metadata: raw,
        paidAt: null,
      });
    } else if (event.outcome === "abandoned") {
      await repo.settleTransaction(tx, txn.id, {
        status: "Abandoned",
        providerTransactionId: event.providerTransactionId,
        channel: event.channel,
        gatewayResponse: event.gatewayResponse,
        failureReason: null,
        paymentId: null,
        metadata: raw,
        paidAt: null,
      });
    } else {
      await repo.settleTransaction(tx, txn.id, {
        status: "Pending",
        providerTransactionId: event.providerTransactionId,
        channel: event.channel,
        gatewayResponse: event.gatewayResponse,
        failureReason: null,
        paymentId: null,
        metadata: raw,
        paidAt: null,
      });
    }

    return { received: true, matched: true };
  });
}
