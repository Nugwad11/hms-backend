/**
 * Billing — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. Three reads serve §1.2's billing surface:
 *
 *   - `findBillLines` — newest-charge-first (`orderedAt DESC, id DESC`), the
 *     codebase-wide clinical-list convention. The billing page renders the mock
 *     array as-is (it does not sort), so no page order exists to reproduce; the
 *     divergence is recorded in `BUILD_STATUS.md`. `id DESC` breaks same-instant
 *     ties so two charges raised together stay deterministic.
 *   - `findInvoices` — newest-invoice-first (`issuedAt DESC, id DESC`).
 *   - `findClaims` — newest-claim-first (`raisedAt DESC, id DESC`).
 *
 * Every read carries `facilityId` explicitly and embeds `patient` in one
 * `include` (§1.2's `patientEmrId` / `patientName` embed), so a list never
 * N+1s. No `select`: the fake resolves includes structurally, and these rows are
 * read once per request into a shaped interface anyway.
 *
 * `bill_lines` has no business-id column and §1.6 lists no invoice series, so no
 * read here fabricates one; `claims` is the one model with a real business id
 * (`claimId`), and it ships as the wire `id`.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** A `Decimal(18,2)` facade; the fake-db stores plain numbers. */
export interface DecimalLike {
  toNumber(): number;
}

export type MoneyValue = DecimalLike | number;

/** The patient fields every billing list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/* ------------------------------------------------------------- row shapes */

/** A `bill_lines` row as the wire reads it, patient embedded. */
export interface BillLineRow {
  /** The row UUID — the wire's `id`, since there is no business id. */
  id: string;
  description: string;
  category: string;
  serviceCentre: string;
  amount: MoneyValue;
  orderedAt: Date;
  billed: boolean;
  patient: EmbeddedPatient;
}

/** An `invoices` row as the wire reads it, patient embedded. */
export interface InvoiceRow {
  /** The row UUID — the wire's `id` is `invoiceNumber`, not this. */
  id: string;
  invoiceNumber: string;
  billingProfile: string;
  insurerName: string | null;
  policyNumber: string | null;
  paCode: string | null;
  subtotal: MoneyValue;
  discount: MoneyValue;
  vat: MoneyValue;
  total: MoneyValue;
  amountPaid: MoneyValue;
  balance: MoneyValue;
  issuedAt: Date;
  voidedAt: Date | null;
  voidReason: string | null;
  patient: EmbeddedPatient;
}

/** A `claims` row as the wire reads it, patient embedded. */
export interface ClaimRow {
  /** The row UUID — the wire's `id` is `claimId`, not this. */
  id: string;
  claimId: string;
  insurerName: string;
  amount: MoneyValue;
  state: string;
  lineCount: number;
  raisedAt: Date;
  paidAt: Date | null;
  paCode: string | null;
  patient: EmbeddedPatient;
}

const embeddedPatient = { select: { emrId: true, firstName: true, lastName: true } } as const;

const billLineInclude = { patient: embeddedPatient } satisfies Prisma.BillLineInclude;
const invoiceInclude = { patient: embeddedPatient } satisfies Prisma.InvoiceInclude;
const claimInclude = { patient: embeddedPatient } satisfies Prisma.ClaimInclude;

/**
 * The charge queues newest-first. `id DESC` breaks `orderedAt` ties so two
 * charges raised in the same instant still have a deterministic order.
 */
export function findBillLines(tx: Tx, where: Prisma.BillLineWhereInput): Promise<BillLineRow[]> {
  return tx.billLine.findMany({
    where,
    orderBy: [{ orderedAt: "desc" }, { id: "desc" }],
    include: billLineInclude,
  });
}

/** The invoice ledger newest-first, `id DESC` breaking `issuedAt` ties. */
export function findInvoices(tx: Tx, where: Prisma.InvoiceWhereInput): Promise<InvoiceRow[]> {
  return tx.invoice.findMany({
    where,
    orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
    include: invoiceInclude,
  });
}

/** The claim ledger newest-first, `id DESC` breaking `raisedAt` ties. */
export function findClaims(tx: Tx, where: Prisma.ClaimWhereInput): Promise<ClaimRow[]> {
  return tx.claim.findMany({
    where,
    orderBy: [{ raisedAt: "desc" }, { id: "desc" }],
    include: claimInclude,
  });
}

/* ------------------------------------------------------------ write queries */

export function findPatientForWrite(tx: Tx, facilityId: string, id: string) {
  return tx.patient.findFirst({
    where: { id, facilityId, deletedAt: null },
    select: {
      id: true,
      emrId: true,
      firstName: true,
      lastName: true,
      billingProfile: true,
      insurerName: true,
      policyNumber: true,
    },
  });
}

export function findFeeItemForWrite(tx: Tx, facilityId: string, id: string) {
  return tx.feeItem.findFirst({
    where: { id, facilityId, active: true },
  });
}

export function findBillLineBySource(
  tx: Tx,
  facilityId: string,
  sourceType: string,
  sourceId: string,
) {
  return tx.billLine.findFirst({
    where: { facilityId, sourceType, sourceId, voidedAt: null },
    select: { id: true },
  });
}

export function createBillLine(
  tx: Tx,
  data: Prisma.BillLineUncheckedCreateInput,
): Promise<BillLineRow> {
  return tx.billLine.create({
    data,
    include: billLineInclude,
  });
}

export function findBillLinesForWrite(tx: Tx, facilityId: string, ids: string[]) {
  return tx.billLine.findMany({
    where: { facilityId, id: { in: ids }, voidedAt: null },
    select: {
      id: true,
      patientId: true,
      amount: true,
      billed: true,
      invoiceId: true,
      claimId: true,
    },
  });
}

export async function attachBillLinesToInvoice(
  tx: Tx,
  facilityId: string,
  ids: string[],
  invoiceId: string,
  billedAt: Date,
): Promise<number> {
  const result = await tx.billLine.updateMany({
    where: { facilityId, id: { in: ids }, billed: false, voidedAt: null },
    data: { billed: true, billedAt, invoiceId },
  });
  return result.count;
}

export function createInvoice(
  tx: Tx,
  data: Prisma.InvoiceUncheckedCreateInput,
): Promise<InvoiceRow> {
  return tx.invoice.create({ data, include: invoiceInclude });
}

export function findInvoiceForWrite(tx: Tx, facilityId: string, id: string) {
  return tx.invoice.findFirst({
    where: { id, facilityId },
    include: { patient: embeddedPatient, lines: { where: { voidedAt: null } } },
  });
}

export function findInvoiceWithDetails(tx: Tx, facilityId: string, idOrNumber: string) {
  return tx.invoice.findFirst({
    where: {
      facilityId,
      OR: [{ id: idOrNumber }, { invoiceNumber: idOrNumber }],
    },
    include: {
      patient: {
        select: {
          id: true,
          emrId: true,
          firstName: true,
          lastName: true,
          phone: true,
          dateOfBirth: true,
          sex: true,
        },
      },
      lines: {
        where: { voidedAt: null },
        orderBy: { orderedAt: "asc" },
      },
      payments: {
        where: { reversedAt: null },
        orderBy: { receivedAt: "desc" },
      },
      claims: {
        orderBy: { raisedAt: "desc" },
      },
    },
  });
}

export function createClaim(tx: Tx, data: Prisma.ClaimUncheckedCreateInput): Promise<ClaimRow> {
  return tx.claim.create({ data, include: claimInclude });
}

export async function attachBillLinesToClaim(
  tx: Tx,
  facilityId: string,
  ids: string[],
  claimId: string,
): Promise<number> {
  const result = await tx.billLine.updateMany({
    where: { facilityId, id: { in: ids }, claimId: null, voidedAt: null },
    data: { claimId },
  });
  return result.count;
}

export function findClaimForWrite(tx: Tx, facilityId: string, id: string) {
  return tx.claim.findFirst({
    where: { facilityId, OR: [{ id }, { claimId: id }] },
  });
}

export async function updateClaim(
  tx: Tx,
  id: string,
  data: Prisma.ClaimUpdateInput,
): Promise<void> {
  await tx.claim.update({ where: { id }, data });
}

export function createWriteOff(tx: Tx, data: Prisma.WriteOffUncheckedCreateInput) {
  return tx.writeOff.create({ data });
}

export function findWriteOff(tx: Tx, facilityId: string, id: string) {
  return tx.writeOff.findFirst({ where: { facilityId, id } });
}

export async function updateWriteOff(
  tx: Tx,
  id: string,
  data: Prisma.WriteOffUpdateInput,
): Promise<void> {
  await tx.writeOff.update({ where: { id }, data });
}

export async function updateInvoiceForWriteOff(
  tx: Tx,
  id: string,
  data: { total: number; balance: number },
): Promise<void> {
  await tx.invoice.update({ where: { id }, data });
}
