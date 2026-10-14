/**
 * Payments — repository. Prisma queries and nothing else.
 *
 * Every model here is tenant-scoped, so the Prisma extension injects `facilityId`
 * and each read additionally carries it explicitly (the billing pattern), keeping
 * the code correct with or without the extension and correct under the fake-db,
 * which does not fake the extension.
 */
import type { PaymentProvider, PaymentTransactionStatus, Prisma } from "@prisma/client";

import type { Tx } from "../../platform/db/prisma.js";

/** A `Decimal(18,2)` facade; the fake-db stores plain numbers. */
export interface DecimalLike {
  toNumber(): number;
}

export type MoneyValue = DecimalLike | number;

interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

const embeddedPatient = { select: { emrId: true, firstName: true, lastName: true } } as const;

/* ------------------------------------------------------------ invoices */

/** The invoice fields a payment needs, patient included for the wire. */
export interface InvoiceForPayment {
  id: string;
  facilityId: string;
  invoiceNumber: string;
  patientId: string;
  total: MoneyValue;
  amountPaid: MoneyValue;
  balance: MoneyValue;
  voidedAt: Date | null;
  patient: EmbeddedPatient;
}

const invoiceForPaymentInclude = { patient: embeddedPatient } satisfies Prisma.InvoiceInclude;

export function findInvoiceById(
  tx: Tx,
  facilityId: string,
  id: string,
): Promise<InvoiceForPayment | null> {
  return tx.invoice.findFirst({
    where: { id, facilityId },
    include: invoiceForPaymentInclude,
  });
}

export function findInvoiceByNumber(
  tx: Tx,
  facilityId: string,
  invoiceNumber: string,
): Promise<InvoiceForPayment | null> {
  return tx.invoice.findFirst({
    where: { invoiceNumber, facilityId },
    include: invoiceForPaymentInclude,
  });
}

export async function updateInvoicePaid(
  tx: Tx,
  id: string,
  data: { amountPaid: number; balance: number },
): Promise<void> {
  await tx.invoice.update({ where: { id }, data });
}

/* ------------------------------------------------------------ payments */

/** A `payments` row as the wire reads it, invoice number and patient embedded. */
export interface PaymentRow {
  id: string;
  facilityId: string;
  invoiceId: string | null;
  patientId: string;
  amount: MoneyValue;
  method: string;
  reference: string | null;
  receivedAt: Date;
  reversedAt: Date | null;
  invoice: { invoiceNumber: string } | null;
  allocations: Array<{ amount: MoneyValue; invoice: { invoiceNumber: string } }>;
  patient: EmbeddedPatient;
}

const paymentInclude = {
  invoice: { select: { invoiceNumber: true } },
  allocations: { include: { invoice: { select: { invoiceNumber: true } } } },
  patient: embeddedPatient,
} satisfies Prisma.PaymentInclude;

export interface CreatePaymentRecord {
  id: string;
  facilityId: string;
  invoiceId: string | null;
  patientId: string;
  amount: number;
  method: string;
  reference: string | null;
  receivedById: string | null;
  receivedAt: Date;
}

export async function createPayment(tx: Tx, input: CreatePaymentRecord): Promise<PaymentRow> {
  return tx.payment.create({
    data: input,
    include: paymentInclude,
  });
}

export function listPayments(
  tx: Tx,
  where: Prisma.PaymentWhereInput,
  take: number,
): Promise<PaymentRow[]> {
  return tx.payment.findMany({
    where,
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take,
    include: paymentInclude,
  });
}

export async function findPaymentById(
  tx: Tx,
  facilityId: string,
  id: string,
): Promise<PaymentRow | null> {
  return tx.payment.findFirst({
    where: { id, facilityId },
    include: paymentInclude,
  });
}

export interface CreatePaymentAllocationRecord {
  id: string;
  facilityId: string;
  paymentId: string;
  invoiceId: string;
  amount: number;
}

export async function createPaymentAllocation(
  tx: Tx,
  input: CreatePaymentAllocationRecord,
): Promise<void> {
  await tx.paymentAllocation.create({ data: input });
}

/* -------------------------------------------------- gateway transactions */

/** A `payment_transactions` row (scalars only; the service owns the mapping). */
export interface PaymentTransactionRow {
  id: string;
  facilityId: string;
  invoiceId: string | null;
  patientId: string | null;
  provider: string;
  providerReference: string;
  providerTransactionId: string | null;
  amount: MoneyValue;
  currency: string;
  status: string;
  authorizationUrl: string | null;
  accessCode: string | null;
  channel: string | null;
  gatewayResponse: string | null;
  failureReason: string | null;
  paymentId: string | null;
  metadata: unknown;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateTransactionRecord {
  id: string;
  facilityId: string;
  invoiceId: string | null;
  patientId: string | null;
  provider: PaymentProvider;
  providerReference: string;
  amount: number;
  currency: string;
  status: PaymentTransactionStatus;
  authorizationUrl: string | null;
  accessCode: string | null;
  initiatedById: string | null;
  metadata: Prisma.InputJsonValue;
}

export async function createTransaction(
  tx: Tx,
  input: CreateTransactionRecord,
): Promise<PaymentTransactionRow> {
  return tx.paymentTransaction.create({ data: input });
}

export function findTransactionByReference(
  tx: Tx,
  facilityId: string,
  providerReference: string,
): Promise<PaymentTransactionRow | null> {
  return tx.paymentTransaction.findFirst({ where: { facilityId, providerReference } });
}

export interface SettleTransactionRecord {
  status: PaymentTransactionStatus;
  providerTransactionId: string | null;
  channel: string | null;
  gatewayResponse: string | null;
  failureReason: string | null;
  paymentId: string | null;
  metadata: Prisma.InputJsonValue;
  paidAt: Date | null;
}

export async function settleTransaction(
  tx: Tx,
  id: string,
  data: SettleTransactionRecord,
): Promise<void> {
  await tx.paymentTransaction.update({ where: { id }, data });
}

/* ------------------------------------------------------------- facility */

/**
 * The facility's `settings` JSON. `Facility` is deliberately extension/RLS-exempt
 * (it is read while choosing a tenant), so this reads by primary key.
 */
export function findFacilitySettings(
  tx: Tx,
  id: string,
): Promise<{ id: string; settings: unknown } | null> {
  return tx.facility.findUnique({ where: { id }, select: { id: true, settings: true } });
}

export async function updateFacilitySettings(
  tx: Tx,
  id: string,
  settings: Prisma.InputJsonValue,
): Promise<void> {
  await tx.facility.update({ where: { id }, data: { settings } });
}
