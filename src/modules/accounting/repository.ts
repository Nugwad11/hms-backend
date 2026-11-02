/**
 * Accounting — repository.
 */
import type { Tx } from "../../platform/db/prisma.js";

export interface DecimalLike {
  toNumber(): number;
}

export type MoneyValue = DecimalLike | number;

export function toMoney(value: MoneyValue | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return typeof value === "number" ? value : value.toNumber();
}

export interface BillLineSummaryRow {
  category: string;
  serviceCentre: string;
  description: string;
  amount: MoneyValue;
  billed: boolean;
  orderedAt: Date;
}

export interface InvoiceSummaryRow {
  id: string;
  invoiceNumber: string;
  total: MoneyValue;
  amountPaid: MoneyValue;
  balance: MoneyValue;
  issuedAt: Date;
  voidedAt: Date | null;
}

export interface PaymentSummaryRow {
  id: string;
  amount: MoneyValue;
  method: string;
  receivedAt: Date;
  reversedAt: Date | null;
}

export interface ClaimSummaryRow {
  id: string;
  amount: MoneyValue;
  state: string;
  raisedAt: Date;
}

export async function findAccountingBillLines(tx: Tx, facilityId: string): Promise<BillLineSummaryRow[]> {
  const rows = await tx.billLine.findMany({
    where: {
      facilityId,
      voidedAt: null,
    },
    orderBy: [{ orderedAt: "desc" }, { id: "desc" }],
  });
  return rows.map((r) => ({
    category: r.category,
    serviceCentre: r.serviceCentre,
    description: r.description,
    amount: r.amount,
    billed: r.billed,
    orderedAt: r.orderedAt,
  }));
}

export async function findAccountingInvoices(tx: Tx, facilityId: string): Promise<InvoiceSummaryRow[]> {
  const rows = await tx.invoice.findMany({
    where: {
      facilityId,
    },
    orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
  });
  return rows.map((r) => ({
    id: r.id,
    invoiceNumber: r.invoiceNumber,
    total: r.total,
    amountPaid: r.amountPaid,
    balance: r.balance,
    issuedAt: r.issuedAt,
    voidedAt: r.voidedAt,
  }));
}

export async function findAccountingPayments(tx: Tx, facilityId: string): Promise<PaymentSummaryRow[]> {
  const rows = await tx.payment.findMany({
    where: {
      facilityId,
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
  });
  return rows.map((r) => ({
    id: r.id,
    amount: r.amount,
    method: r.method,
    receivedAt: r.receivedAt,
    reversedAt: r.reversedAt,
  }));
}

export async function findAccountingClaims(tx: Tx, facilityId: string): Promise<ClaimSummaryRow[]> {
  const rows = await tx.claim.findMany({
    where: {
      facilityId,
    },
    orderBy: [{ raisedAt: "desc" }, { id: "desc" }],
  });
  return rows.map((r) => ({
    id: r.id,
    amount: r.amount,
    state: r.state,
    raisedAt: r.raisedAt,
  }));
}
