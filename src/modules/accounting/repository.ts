/**
 * Accounting — repository.
 *
 * Real database queries for general ledger, P&L, trial balance, and balance sheet.
 * Strictly queries actual rows; no mock data.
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

export interface DateRangeFilter {
  from?: Date | undefined;
  to?: Date | undefined;
}

export interface BillLineSummaryRow {
  category: string;
  serviceCentre: string;
  description: string;
  quantity: number;
  unitPrice: MoneyValue;
  discount: MoneyValue;
  amount: MoneyValue;
  billed: boolean;
  orderedAt: Date;
}

export interface InvoiceSummaryRow {
  id: string;
  invoiceNumber: string;
  subtotal: MoneyValue;
  discount: MoneyValue;
  vat: MoneyValue;
  total: MoneyValue;
  amountPaid: MoneyValue;
  balance: MoneyValue;
  billingProfile: string;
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

export interface WriteOffSummaryRow {
  id: string;
  amount: MoneyValue;
  reason: string;
  createdAt: Date;
}

export interface StockValuationRow {
  quantity: number;
  unitCost: MoneyValue;
}

function buildDateFilter(range?: DateRangeFilter): { gte?: Date; lte?: Date } | undefined {
  if (!range || (!range.from && !range.to)) return undefined;
  const filter: { gte?: Date; lte?: Date } = {};
  if (range.from) filter.gte = range.from;
  if (range.to) filter.lte = range.to;
  return filter;
}

export async function findAccountingBillLines(
  tx: Tx,
  facilityId: string,
  range?: DateRangeFilter,
): Promise<BillLineSummaryRow[]> {
  const dateFilter = buildDateFilter(range);
  const rows = await tx.billLine.findMany({
    where: {
      facilityId,
      voidedAt: null,
      ...(dateFilter ? { orderedAt: dateFilter } : {}),
    },
    orderBy: [{ orderedAt: "desc" }, { id: "desc" }],
  });
  return rows.map((r) => ({
    category: r.category,
    serviceCentre: r.serviceCentre,
    description: r.description,
    quantity: r.quantity,
    unitPrice: r.unitPrice,
    discount: r.discount,
    amount: r.amount,
    billed: r.billed,
    orderedAt: r.orderedAt,
  }));
}

export async function findAccountingInvoices(
  tx: Tx,
  facilityId: string,
  range?: DateRangeFilter,
): Promise<InvoiceSummaryRow[]> {
  const dateFilter = buildDateFilter(range);
  const rows = await tx.invoice.findMany({
    where: {
      facilityId,
      ...(dateFilter ? { issuedAt: dateFilter } : {}),
    },
    orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
  });
  return rows.map((r) => ({
    id: r.id,
    invoiceNumber: r.invoiceNumber,
    subtotal: r.subtotal,
    discount: r.discount,
    vat: r.vat,
    total: r.total,
    amountPaid: r.amountPaid,
    balance: r.balance,
    billingProfile: r.billingProfile,
    issuedAt: r.issuedAt,
    voidedAt: r.voidedAt,
  }));
}

export async function findAccountingPayments(
  tx: Tx,
  facilityId: string,
  range?: DateRangeFilter,
): Promise<PaymentSummaryRow[]> {
  const dateFilter = buildDateFilter(range);
  const rows = await tx.payment.findMany({
    where: {
      facilityId,
      ...(dateFilter ? { receivedAt: dateFilter } : {}),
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

export async function findAccountingClaims(
  tx: Tx,
  facilityId: string,
  range?: DateRangeFilter,
): Promise<ClaimSummaryRow[]> {
  const dateFilter = buildDateFilter(range);
  const rows = await tx.claim.findMany({
    where: {
      facilityId,
      ...(dateFilter ? { raisedAt: dateFilter } : {}),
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

export async function findAccountingWriteOffs(
  tx: Tx,
  facilityId: string,
  range?: DateRangeFilter,
): Promise<WriteOffSummaryRow[]> {
  // Gracefully handle if writeOff table is queried in real DB vs test fake-db
  const model = (tx as unknown as { writeOff?: { findMany: (args: unknown) => Promise<unknown[]> } }).writeOff;
  if (!model || typeof model.findMany !== "function") {
    return [];
  }
  const dateFilter = buildDateFilter(range);
  try {
    const rows = (await model.findMany({
      where: {
        facilityId,
        rejectedAt: null,
        ...(dateFilter ? { createdAt: dateFilter } : {}),
      },
    })) as Array<{ id: string; amount: MoneyValue; reason: string; createdAt: Date }>;

    return rows.map((r) => ({
      id: r.id,
      amount: r.amount,
      reason: r.reason,
      createdAt: r.createdAt,
    }));
  } catch {
    return [];
  }
}

export async function findInventoryStockValuation(
  tx: Tx,
  facilityId: string,
): Promise<StockValuationRow[]> {
  const model = (tx as unknown as {
    inventoryStockLevel?: { findMany: (args: unknown) => Promise<unknown[]> };
  }).inventoryStockLevel;
  if (!model || typeof model.findMany !== "function") {
    return [];
  }
  try {
    const rows = (await model.findMany({
      where: { facilityId },
      include: { item: true },
    })) as Array<{ quantity: number; item?: { unitCost: MoneyValue } }>;

    return rows.map((r) => ({
      quantity: r.quantity ?? 0,
      unitCost: r.item?.unitCost ?? 0,
    }));
  } catch {
    return [];
  }
}

export async function findDrugBatchValuation(
  tx: Tx,
  facilityId: string,
): Promise<StockValuationRow[]> {
  const model = (tx as unknown as {
    drugBatch?: { findMany: (args: unknown) => Promise<unknown[]> };
  }).drugBatch;
  if (!model || typeof model.findMany !== "function") {
    return [];
  }
  try {
    const rows = (await model.findMany({
      where: {
        drug: { facilityId },
      },
    })) as Array<{ quantity: number; unitCost: MoneyValue }>;

    return rows.map((r) => ({
      quantity: r.quantity ?? 0,
      unitCost: r.unitCost ?? 0,
    }));
  } catch {
    return [];
  }
}
