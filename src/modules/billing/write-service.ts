import { Prisma } from "@prisma/client";

import { env } from "../../config/env.js";
import { PERMISSIONS, ID_SERIES } from "../../config/constants.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import { requireActor } from "../../platform/db/request-context.js";
import { nextBusinessId, withTenantTransaction } from "../../platform/db/transaction.js";
import { ConflictError, NotFoundError, UnprocessableError } from "../../platform/errors/index.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import * as repo from "./repository.js";
import type {
  ChargeInput,
  CreateClaimInput,
  CreateInvoiceInput,
  CreateWriteOffInput,
} from "./write-schemas.js";
import type { ClaimWire, InvoiceWire } from "./schemas.js";

const P = PERMISSIONS;

interface BillingWriteRequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

function auditMeta(ctx: BillingWriteRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    ...(ctx.ipAddress === null ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null ? {} : { userAgent: ctx.userAgent }),
  };
}

function cents(value: number): number {
  return Math.round(value * 100);
}

function money(value: { toNumber(): number } | number): number {
  return typeof value === "number" ? value : value.toNumber();
}

function invoiceWire(row: repo.InvoiceRow): InvoiceWire {
  return {
    id: row.invoiceNumber,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    billingProfile: row.billingProfile as InvoiceWire["billingProfile"],
    insurerName: row.insurerName,
    policyNumber: row.policyNumber,
    paCode: row.paCode,
    subtotal: money(row.subtotal),
    discount: money(row.discount),
    vat: money(row.vat),
    total: money(row.total),
    amountPaid: money(row.amountPaid),
    balance: money(row.balance),
    issuedAt: row.issuedAt.toISOString(),
    voidedAt: row.voidedAt?.toISOString() ?? null,
    voidReason: row.voidReason,
  };
}

function claimWire(row: repo.ClaimRow): ClaimWire {
  return {
    id: row.claimId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    insurer: row.insurerName,
    amount: money(row.amount),
    state: row.state as ClaimWire["state"],
    lines: row.lineCount,
    raisedAt: row.raisedAt.toISOString(),
    ...(row.paidAt === null ? {} : { paidAt: row.paidAt.toISOString() }),
    ...(row.paCode === null ? {} : { paCode: row.paCode }),
  };
}

function assertInvoiceLines(
  lines: Array<{ patientId: string; billed: boolean }>,
  ids: string[],
): string {
  if (lines.length !== ids.length) {
    throw new UnprocessableError(
      "One or more bill lines are missing, voided, or belong to another facility.",
    );
  }
  if (lines.some((line) => line.billed)) {
    throw new ConflictError("One or more bill lines have already been invoiced.");
  }
  const patientIds = new Set(lines.map((line) => line.patientId));
  if (patientIds.size !== 1) {
    throw new UnprocessableError("An invoice can contain bill lines for only one patient.");
  }
  return lines[0]!.patientId;
}

export function createCharge(
  input: ChargeInput,
  ctx: BillingWriteRequestContext,
): Promise<ReturnType<typeof chargeWire>> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);
  return withTenantTransaction(
    async (tx) => {
      const patient = await repo.findPatientForWrite(tx, actor.facilityId, input.patientId);
      if (patient === null) throw new NotFoundError("Patient", input.patientId);
      const fee = await repo.findFeeItemForWrite(tx, actor.facilityId, input.feeItemId);
      if (fee === null) throw new NotFoundError("Active fee item", input.feeItemId);
      const existing = await repo.findBillLineBySource(
        tx,
        actor.facilityId,
        input.sourceType,
        input.sourceId,
      );
      if (existing !== null) {
        throw new ConflictError("This source order already has a bill line.", {
          details: { billLineId: existing.id },
        });
      }

      const unitPrice = money(fee.unitPrice);
      const amountCents = input.quantity * cents(unitPrice) - cents(input.discount);
      if (amountCents < 0) {
        throw new UnprocessableError("The discount cannot exceed the charge amount.");
      }
      const id = newId();
      const now = new Date();
      const line = await repo.createBillLine(tx, {
        id,
        facilityId: actor.facilityId,
        patientId: patient.id,
        ...(input.encounterId === undefined ? {} : { encounterId: input.encounterId }),
        ...(input.admissionId === undefined ? {} : { admissionId: input.admissionId }),
        ...(input.clinicId === undefined ? {} : { clinicId: input.clinicId }),
        category: fee.category,
        serviceCentre: input.serviceCentre,
        description: fee.name,
        quantity: input.quantity,
        unitPrice,
        discount: input.discount,
        amount: amountCents / 100,
        orderedAt: now,
        billed: false,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        tab: input.tab,
      });
      await writeAudit(
        tx,
        {
          action: "billing.charge_created",
          entityType: "bill_line",
          entityId: line.id,
          businessId: input.sourceType,
          after: {
            patientId: patient.id,
            feeItemId: fee.id,
            quantity: input.quantity,
            unitPrice,
            discount: input.discount,
            amount: amountCents / 100,
            sourceId: input.sourceId,
          },
        },
        auditMeta(ctx),
      );
      return chargeWire(line);
    },
    { facilityId: actor.facilityId, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

function chargeWire(row: repo.BillLineRow) {
  return {
    id: row.id,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    description: row.description,
    category: row.category,
    serviceCentre: row.serviceCentre,
    amount: money(row.amount),
    orderedAt: row.orderedAt.toISOString(),
    billed: row.billed,
  };
}

export function createInvoice(
  input: CreateInvoiceInput,
  ctx: BillingWriteRequestContext,
): Promise<InvoiceWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);
  return withTenantTransaction(
    async (tx) => {
      const lines = await repo.findBillLinesForWrite(tx, actor.facilityId, input.lineIds);
      const patientId = assertInvoiceLines(lines, input.lineIds);
      const patient = await repo.findPatientForWrite(tx, actor.facilityId, patientId);
      if (patient === null) throw new NotFoundError("Patient", patientId);

      const subtotalCents = lines.reduce((total, line) => total + cents(money(line.amount)), 0);
      const discountCents = cents(input.discount);
      const vatCents = cents(input.vat);
      if (discountCents > subtotalCents) {
        throw new UnprocessableError("The invoice discount cannot exceed its subtotal.");
      }
      const totalCents = subtotalCents - discountCents + vatCents;
      if (totalCents <= 0)
        throw new UnprocessableError("An invoice total must be greater than zero.");

      const insurerName = input.insurerName ?? patient.insurerName ?? null;
      if (input.billingProfile === "Insurance" && insurerName === null) {
        throw new UnprocessableError("An insurer is required for an insurance invoice.");
      }
      if (
        input.billingProfile === "Insurance" &&
        env.BILLING_REQUIRE_PA_CODE_FOR_INSURANCE &&
        !input.paCode
      ) {
        throw new UnprocessableError(
          "A pre-authorisation code is required for an insurance invoice.",
        );
      }

      const id = newId();
      const now = new Date();
      const row = await repo.createInvoice(tx, {
        id,
        facilityId: actor.facilityId,
        invoiceNumber: `INV-${id}`,
        patientId,
        billingProfile: input.billingProfile,
        insurerName,
        policyNumber: input.policyNumber ?? patient.policyNumber,
        paCode: input.paCode ?? null,
        subtotal: subtotalCents / 100,
        discount: discountCents / 100,
        vat: vatCents / 100,
        total: totalCents / 100,
        amountPaid: 0,
        balance: totalCents / 100,
        issuedAt: now,
      });
      const updatedCount = await repo.attachBillLinesToInvoice(
        tx,
        actor.facilityId,
        input.lineIds,
        row.id,
        now,
      );
      if (updatedCount !== input.lineIds.length) {
        throw new ConflictError(
          "One or more bill lines were invoiced concurrently. Retry with the current queue.",
        );
      }
      await writeAudit(
        tx,
        {
          action: "billing.invoice_raised",
          entityType: "invoice",
          entityId: row.id,
          businessId: row.invoiceNumber,
          after: {
            patientId,
            lineIds: input.lineIds,
            subtotal: subtotalCents / 100,
            discount: discountCents / 100,
            vat: vatCents / 100,
            total: totalCents / 100,
          },
        },
        auditMeta(ctx),
      );
      return invoiceWire(row);
    },
    { facilityId: actor.facilityId, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export function createClaim(
  input: CreateClaimInput,
  ctx: BillingWriteRequestContext,
): Promise<ClaimWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);
  return withTenantTransaction(
    async (tx) => {
      const invoice = await repo.findInvoiceForWrite(tx, actor.facilityId, input.invoiceId);
      if (invoice === null) throw new NotFoundError("Invoice", input.invoiceId);
      if (invoice.voidedAt !== null)
        throw new UnprocessableError("A claim cannot be raised against a voided invoice.");
      if (invoice.billingProfile !== "Insurance") {
        throw new UnprocessableError("A claim can only be raised against an insurance invoice.");
      }

      const allowedLines = new Map(
        invoice.lines.filter((line) => line.claimId === null).map((line) => [line.id, line]),
      );
      const lineIds = input.lineIds ?? [...allowedLines.keys()];
      if (lineIds.length === 0 || lineIds.some((id) => !allowedLines.has(id))) {
        throw new UnprocessableError(
          "Claims must contain unclaimed bill lines from the selected invoice.",
        );
      }
      if (new Set(lineIds).size !== lineIds.length) {
        throw new UnprocessableError("A bill line may appear only once in a claim.");
      }
      const selected = lineIds.map((id) => allowedLines.get(id)!);
      const amountCents = selected.reduce((total, line) => total + cents(money(line.amount)), 0);
      const insurerName = input.insurerName;
      if (env.BILLING_REQUIRE_PA_CODE_FOR_INSURANCE && !input.paCode && !invoice.paCode) {
        throw new UnprocessableError(
          "A pre-authorisation code is required for an insurance claim.",
        );
      }

      const now = new Date();
      const sequence = await nextBusinessId(tx, ID_SERIES.CLAIM.key, ID_SERIES.CLAIM.period, now);
      const row = await repo.createClaim(tx, {
        id: newId(),
        facilityId: actor.facilityId,
        claimId: formatBusinessId(ID_SERIES.CLAIM, now, sequence),
        patientId: invoice.patientId,
        invoiceId: invoice.id,
        insurerName,
        insurerCode: input.insurerCode ?? null,
        policyNumber: input.policyNumber ?? invoice.policyNumber,
        paCode: input.paCode ?? invoice.paCode,
        amount: amountCents / 100,
        state: "Draft",
        lineCount: lineIds.length,
        raisedAt: now,
        notes: input.notes ?? null,
      });
      const updatedCount = await repo.attachBillLinesToClaim(tx, actor.facilityId, lineIds, row.id);
      if (updatedCount !== lineIds.length) {
        throw new ConflictError(
          "One or more bill lines were claimed concurrently. Retry with the current invoice.",
        );
      }
      await writeAudit(
        tx,
        {
          action: "billing.claim_raised",
          entityType: "claim",
          entityId: row.id,
          businessId: row.claimId,
          after: { invoiceId: invoice.id, amount: amountCents / 100, lineIds },
        },
        auditMeta(ctx),
      );
      return claimWire(row);
    },
    { facilityId: actor.facilityId, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export function submitClaim(id: string, ctx: BillingWriteRequestContext): Promise<ClaimWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE);
  return withTenantTransaction(
    async (tx) => {
      const claim = await repo.findClaimForWrite(tx, actor.facilityId, id);
      if (claim === null) throw new NotFoundError("Claim", id);
      if (claim.state !== "Draft") throw new ConflictError("Only a draft claim can be submitted.");
      await repo.updateClaim(tx, claim.id, { state: "Open", submittedAt: new Date() });
      const updated = await repo.findClaims(tx, { facilityId: actor.facilityId, id: claim.id });
      if (updated[0] === undefined) throw new NotFoundError("Claim", id);
      await writeAudit(
        tx,
        {
          action: "billing.claim_submitted",
          entityType: "claim",
          entityId: id,
          businessId: claim.claimId,
          after: { state: "Open" },
        },
        auditMeta(ctx),
      );
      return claimWire(updated[0]);
    },
    { facilityId: actor.facilityId },
  );
}

export function payClaim(
  id: string,
  input: { reference?: string },
  ctx: BillingWriteRequestContext,
): Promise<ClaimWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_APPROVE_CLAIM);
  return withTenantTransaction(
    async (tx) => {
      const claim = await repo.findClaimForWrite(tx, actor.facilityId, id);
      if (claim === null) throw new NotFoundError("Claim", id);
      if (claim.state !== "Open") throw new ConflictError("Only an open claim can be marked paid.");
      if (claim.invoiceId === null)
        throw new UnprocessableError("The claim has no invoice to settle.");
      const invoice = await repo.findInvoiceForWrite(tx, actor.facilityId, claim.invoiceId);
      if (invoice === null) throw new NotFoundError("Invoice", claim.invoiceId);
      const amount = money(claim.amount);
      if (amount > money(invoice.balance)) {
        throw new UnprocessableError("The claim amount exceeds the invoice's outstanding balance.");
      }

      const payment = await tx.payment.create({
        data: {
          id: newId(),
          facilityId: actor.facilityId,
          invoiceId: invoice.id,
          patientId: invoice.patientId,
          amount,
          method: "Insurance settlement",
          reference: input.reference ?? null,
          receivedById: actor.userId,
          receivedAt: new Date(),
        },
      });
      await tx.paymentAllocation.create({
        data: {
          id: newId(),
          facilityId: actor.facilityId,
          paymentId: payment.id,
          invoiceId: invoice.id,
          amount,
        },
      });
      const amountPaid = money(invoice.amountPaid) + amount;
      const balance = money(invoice.balance) - amount;
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { amountPaid, balance },
      });
      await repo.updateClaim(tx, claim.id, { state: "Paid", paidAt: new Date() });
      const updated = await repo.findClaims(tx, { facilityId: actor.facilityId, id: claim.id });
      if (updated[0] === undefined) throw new NotFoundError("Claim", id);
      await writeAudit(
        tx,
        {
          action: "billing.claim_paid",
          entityType: "claim",
          entityId: id,
          businessId: claim.claimId,
          after: { paymentId: payment.id, amount, balance },
        },
        auditMeta(ctx),
      );
      return claimWire(updated[0]);
    },
    { facilityId: actor.facilityId, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export function createWriteOff(
  input: CreateWriteOffInput,
  ctx: BillingWriteRequestContext,
): Promise<{ id: string; amount: number; requiresApproval: boolean; approvedAt: string | null }> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE_OFF);
  return withTenantTransaction(
    async (tx) => {
      const invoice = await repo.findInvoiceForWrite(tx, actor.facilityId, input.invoiceId);
      if (invoice === null) throw new NotFoundError("Invoice", input.invoiceId);
      if (invoice.voidedAt !== null)
        throw new UnprocessableError("A voided invoice cannot be written off.");
      const amount = Math.round(input.amount * 100) / 100;
      if (amount > money(invoice.balance)) {
        throw new UnprocessableError("The write-off exceeds the invoice's outstanding balance.");
      }
      if (env.WRITE_OFF_REASON_REQUIRED && input.reason.trim().length === 0) {
        throw new UnprocessableError("A reason is required for every write-off.");
      }
      const requiresApproval = amount > env.WRITE_OFF_REQUIRES_APPROVAL_ABOVE;
      const now = new Date();
      const row = await repo.createWriteOff(tx, {
        id: newId(),
        facilityId: actor.facilityId,
        patientId: invoice.patientId,
        invoiceId: invoice.id,
        amount,
        reason: input.reason,
        requiresApproval,
        requestedById: actor.userId,
        requestedAt: now,
        ...(!requiresApproval ? { approvedById: actor.userId, approvedAt: now } : {}),
      });
      if (!requiresApproval) {
        await repo.updateInvoiceForWriteOff(tx, invoice.id, {
          total: money(invoice.total) - amount,
          balance: money(invoice.balance) - amount,
        });
      }
      await writeAudit(
        tx,
        {
          action: "billing.write_off_requested",
          entityType: "write_off",
          entityId: row.id,
          businessId: invoice.invoiceNumber,
          after: { amount, reason: input.reason, requiresApproval },
        },
        auditMeta(ctx),
      );
      return {
        id: row.id,
        amount,
        requiresApproval,
        approvedAt: requiresApproval ? null : now.toISOString(),
      };
    },
    { facilityId: actor.facilityId, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export function approveWriteOff(
  id: string,
  ctx: BillingWriteRequestContext,
): Promise<{ id: string; amount: number; approvedAt: string }> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE_OFF);
  return withTenantTransaction(
    async (tx) => {
      const row = await repo.findWriteOff(tx, actor.facilityId, id);
      if (row === null) throw new NotFoundError("Write-off", id);
      if (!row.requiresApproval || row.approvedAt !== null || row.rejectedAt !== null) {
        throw new ConflictError("This write-off is not awaiting approval.");
      }
      if (row.requestedById === actor.userId) {
        throw new UnprocessableError(
          "A write-off request must be approved by another billing officer.",
        );
      }
      if (row.invoiceId === null) throw new UnprocessableError("The write-off has no invoice.");
      const invoice = await repo.findInvoiceForWrite(tx, actor.facilityId, row.invoiceId);
      if (invoice === null) throw new NotFoundError("Invoice", row.invoiceId);
      const amount = money(row.amount);
      if (amount > money(invoice.balance)) {
        throw new UnprocessableError(
          "The invoice balance changed and no longer covers this write-off.",
        );
      }
      const now = new Date();
      await repo.updateWriteOff(tx, row.id, { approvedById: actor.userId, approvedAt: now });
      await repo.updateInvoiceForWriteOff(tx, invoice.id, {
        total: money(invoice.total) - amount,
        balance: money(invoice.balance) - amount,
      });
      await writeAudit(
        tx,
        {
          action: "billing.write_off_approved",
          entityType: "write_off",
          entityId: id,
          businessId: invoice.invoiceNumber,
          after: { amount, approvedAt: now.toISOString() },
        },
        auditMeta(ctx),
      );
      return { id: row.id, amount, approvedAt: now.toISOString() };
    },
    { facilityId: actor.facilityId, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export function rejectWriteOff(
  id: string,
  reason: string,
  ctx: BillingWriteRequestContext,
): Promise<{ id: string; rejectedAt: string }> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.BILLING_WRITE_OFF);
  return withTenantTransaction(
    async (tx) => {
      const row = await repo.findWriteOff(tx, actor.facilityId, id);
      if (row === null) throw new NotFoundError("Write-off", id);
      if (!row.requiresApproval || row.approvedAt !== null || row.rejectedAt !== null) {
        throw new ConflictError("This write-off is not awaiting approval.");
      }
      if (row.requestedById === actor.userId) {
        throw new UnprocessableError(
          "A write-off request must be rejected by another billing officer.",
        );
      }
      const now = new Date();
      await repo.updateWriteOff(tx, row.id, { rejectedAt: now, rejectReason: reason });
      await writeAudit(
        tx,
        {
          action: "billing.write_off_rejected",
          entityType: "write_off",
          entityId: id,
          businessId: null,
          after: { reason, rejectedAt: now.toISOString() },
        },
        auditMeta(ctx),
      );
      return { id, rejectedAt: now.toISOString() };
    },
    { facilityId: actor.facilityId },
  );
}
