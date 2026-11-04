/**
 * Billing — service.
 *
 * §1.2's billing read surface, three plain `{ data }` lists (the billing page
 * renders each ledger whole and filters its tabs client-side, so paging would
 * be ceremony over a bounded period's worth of rows):
 *
 *   GET /billing   → charge lines newest-first, `?patient=`, `?tab=`
 *   GET /invoices  → invoices newest-first, `?patient=`, `?billingProfile=`
 *   GET /claims    → insurance claims newest-first, `?patient=`
 *
 * ## A voided charge is not a charge
 *
 * `bill_lines.voidedAt` marks a line entered in error. A voided line is the
 * tombstone of a charge that no longer stands — surfacing it in the billing
 * queue would present money the ledger has formally withdrawn — so the read
 * requires `voidedAt: null`. Whether voiding an invoice cascades to its lines is
 * a write-path decision; the read side only honours the flag.
 *
 * ## Wire identity per model
 *
 * `claims` carries the real `CLM/YY/MM/NNNN` business id, so that is the wire
 * `id`; `bill_lines` has no business id, so its row UUID ships; `invoices` has
 * the `invoiceNumber` business column, so that ships. §1.6 registers no invoice
 * series, so the value is never composed here — only passed through. The
 * choices are recorded in `BUILD_STATUS.md`.
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * On `/claims`, `paidAt` and `paCode` drop out when their column is null —
 * `?:` in `lib/types.ts` means absent, and `exactOptionalPropertyTypes` forbids
 * writing `undefined` into them. `/invoices` has no frontend contract, so its
 * nullable columns are kept `null` instead: dropping them would hide the very
 * numbers settlement is computed from.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { NotFoundError } from "../../platform/errors/index.js";
import {
  findBillLines,
  findClaims,
  findInvoiceWithDetails,
  findInvoices,
  type BillLineRow,
  type ClaimRow,
  type InvoiceRow,
  type MoneyValue,
} from "./repository.js";
import type {
  BillLineWire,
  BillingCategoryWire,
  BillingProfileWire,
  BillingQuery,
  ClaimStateWire,
  ClaimWire,
  ClaimsQuery,
  InvoiceDetailWire,
  InvoiceWire,
  InvoicesQuery,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). One shape
 * serves all three models: each relates `patient` identically. The union at the
 * boundary has already proven the value is one of the two; the EMR pattern
 * decides which predicate builds, and the EMR branch requires a live patient —
 * a deleted patient's charges must not be discoverable.
 */
function patientScope(patient: string | undefined): {
  patient?: { emrId: string; deletedAt: null };
  patientId?: string;
} {
  if (patient === undefined) return {};
  return PATIENT_EMR_ID.test(patient)
    ? { patient: { emrId: patient, deletedAt: null } }
    : { patientId: patient };
}

/** A `Decimal(18,2)` arrives as a `Prisma.Decimal`; the fake stores a number. */
function toMoney(value: MoneyValue): number {
  return typeof value === "number" ? value : value.toNumber();
}

/** The §1.2 embed: `patientName` beside the EMR id on every billing list. */
function patientNames(patient: { emrId: string; firstName: string; lastName: string }): {
  patientEmrId: string;
  patientName: string;
} {
  return {
    patientEmrId: patient.emrId,
    patientName: `${patient.firstName} ${patient.lastName}`,
  };
}

function toBillLineWire(row: BillLineRow): BillLineWire {
  return {
    id: row.id,
    ...patientNames(row.patient),
    description: row.description,
    // The registry's vocabulary, passed through verbatim; the page renders it.
    category: row.category as BillingCategoryWire,
    serviceCentre: row.serviceCentre,
    amount: toMoney(row.amount),
    orderedAt: row.orderedAt.toISOString(),
    billed: row.billed,
  };
}

function toInvoiceWire(row: InvoiceRow): InvoiceWire {
  return {
    id: row.invoiceNumber,
    ...patientNames(row.patient),
    billingProfile: row.billingProfile as BillingProfileWire,
    insurerName: row.insurerName,
    policyNumber: row.policyNumber,
    paCode: row.paCode,
    subtotal: toMoney(row.subtotal),
    discount: toMoney(row.discount),
    vat: toMoney(row.vat),
    total: toMoney(row.total),
    amountPaid: toMoney(row.amountPaid),
    balance: toMoney(row.balance),
    issuedAt: row.issuedAt.toISOString(),
    voidedAt: row.voidedAt?.toISOString() ?? null,
    voidReason: row.voidReason,
  };
}

function toClaimWire(row: ClaimRow): ClaimWire {
  return {
    id: row.claimId,
    ...patientNames(row.patient),
    insurer: row.insurerName,
    amount: toMoney(row.amount),
    state: row.state as ClaimStateWire,
    lines: row.lineCount,
    raisedAt: row.raisedAt.toISOString(),
    // Optional in the contract: omit, do not send null.
    ...(row.paidAt === null ? {} : { paidAt: row.paidAt.toISOString() }),
    ...(row.paCode === null ? {} : { paCode: row.paCode }),
  };
}

/** `GET /api/v1/billing` — the charge queues, newest first, voided rows gone. */
export function listBillLines(query: BillingQuery): Promise<BillLineWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findBillLines(tx, {
        facilityId,
        // A voided line no longer stands (see the file header).
        voidedAt: null,
        ...(query.tab === undefined ? {} : { tab: query.tab }),
        ...patientScope(query.patient),
      });
      return rows.map(toBillLineWire);
    },
    { facilityId },
  );
}

/** `GET /api/v1/invoices` — the invoice ledger, newest first. */
export function listInvoices(query: InvoicesQuery): Promise<InvoiceWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findInvoices(tx, {
        facilityId,
        ...(query.billingProfile === undefined ? {} : { billingProfile: query.billingProfile }),
        ...patientScope(query.patient),
      });
      return rows.map(toInvoiceWire);
    },
    { facilityId },
  );
}

/** `GET /api/v1/claims` — the insurance claim ledger, newest first. */
export function listClaims(query: ClaimsQuery): Promise<ClaimWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findClaims(tx, { facilityId, ...patientScope(query.patient) });
      return rows.map(toClaimWire);
    },
    { facilityId },
  );
}

/** `GET /api/v1/invoices/:id` — single invoice with lines, payments, and claims. */
export function getInvoice(idOrNumber: string): Promise<InvoiceDetailWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const row = await findInvoiceWithDetails(tx, facilityId, idOrNumber);
      if (!row) {
        throw new NotFoundError("Invoice", idOrNumber);
      }
      return {
        ...toInvoiceWire(row),
        patient: {
          id: row.patient.id,
          emrId: row.patient.emrId,
          firstName: row.patient.firstName,
          lastName: row.patient.lastName,
          phone: (row.patient as { phone?: string | null }).phone ?? null,
          dateOfBirth:
            (row.patient as { dateOfBirth?: Date | string }).dateOfBirth instanceof Date
              ? (row.patient as { dateOfBirth: Date }).dateOfBirth.toISOString()
              : String((row.patient as { dateOfBirth?: Date | string }).dateOfBirth ?? ""),
          sex: (row.patient as { sex?: string }).sex ?? "Unknown",
        },
        lines: (row.lines ?? []).map((l) => ({
          id: l.id,
          description: l.description,
          category: l.category as BillingCategoryWire,
          serviceCentre: l.serviceCentre,
          amount: toMoney(l.amount),
          orderedAt: l.orderedAt.toISOString(),
          billed: l.billed,
        })),
        payments: (row.payments ?? []).map((p) => ({
          id: p.id,
          amount: toMoney(p.amount),
          method: p.method,
          receivedAt: p.receivedAt.toISOString(),
          receivedById: p.receivedById ?? null,
          reference: p.reference ?? null,
        })),
        claims: (row.claims ?? []).map((c) => ({
          id: c.id,
          claimId: c.claimId,
          insurerName: c.insurerName,
          amount: toMoney(c.amount),
          state: c.state,
          raisedAt: c.raisedAt.toISOString(),
          paCode: c.paCode ?? null,
        })),
      };
    },
    { facilityId },
  );
}
