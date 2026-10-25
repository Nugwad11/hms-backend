/**
 * Pharmacy — service.
 *
 * §1.2's pharmacy read surface, two plain `{ data }` lists (the pharmacy page
 * and the profile's regimen tab each render their list whole and filter tabs
 * client-side, so paging would be ceremony over a bounded set):
 *
 *   GET /prescriptions → prescriptions newest-first, `?patient=`
 *   GET /drugs         → the active drug catalogue
 *
 * ## Wire `id` is the business id
 *
 * `prescriptions.prescriptionId` (`RX/YY/MM/NNNN`) is the identity the
 * frontend knows; the row UUID has no wire home — the same rule as labs'
 * `LAB/…`, appointments' `APT/…` and imaging's `SC…`. The line's `id` is the
 * row UUID, because `prescription_lines` has no business-id column (§1.6
 * lists no format for it).
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * `formulary`, line `dose` / `note`, `allergyAlert`, `substitution`,
 * `dispensedAt`, `cost` and `outstandingBill` drop out when their column is
 * null — `?:` in `lib/types.ts` means absent.
 *
 * ## The substitution bundle is all-or-nothing
 *
 * `Prescription.substitution` types all four members as required inside the
 * optional object, so it surfaces iff `substitutionFrom`, `substitutionTo`,
 * `substitutionReason` and `substitutedAt` are all set. A partial record would
 * force one of the members to be invented, so the whole bundle drops — the
 * same rule laboratory applies to its `specimen` bundle.
 */
import { requireActor, requireFacilityId } from "../../platform/db/request-context.js";
import { nextBusinessId, withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import { ID_SERIES, PERMISSIONS } from "../../config/constants.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { ConflictError, NotFoundError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { currentContext } from "../../http/middleware/request-context.js";
import {
  createPrescriptionRow,
  findDrugs,
  findPatientByEmrOrId,
  findPrescriptions,
  type MoneyValue,
  type PrescriptionLineRow,
  type PrescriptionRow,
} from "./repository.js";
import type {
  CreatePrescriptionInput,
  DrugWire,
  PrescriptionLineWire,
  PrescriptionsQuery,
  PrescriptionWire,
  PharmacyStockBatchWire,
  ReceiveDrugStockInput,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union
 * at the boundary has already proven the value is one of the two; the EMR
 * pattern decides which predicate builds, and the EMR branch requires a live
 * patient — a deleted patient's prescriptions must not be discoverable.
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

function toPrescriptionLineWire(row: PrescriptionLineRow): PrescriptionLineWire {
  return {
    id: row.id,
    generic: row.generic,
    brand: row.brand,
    strength: row.strength,
    frequency: row.frequency,
    ...(row.dose === null ? {} : { dose: row.dose }),
    durationDays: row.durationDays,
    refillable: row.refillable,
    ...(row.note === null ? {} : { note: row.note }),
  };
}

function toPrescriptionWire(row: PrescriptionRow): PrescriptionWire {
  // The bundle is all-or-nothing: all four columns set, or nothing (see header).
  const substitution =
    row.substitutionFrom !== null &&
    row.substitutionTo !== null &&
    row.substitutionReason !== null &&
    row.substitutedAt !== null
      ? {
          from: row.substitutionFrom,
          to: row.substitutionTo,
          reason: row.substitutionReason,
          at: row.substitutedAt.toISOString(),
        }
      : undefined;
  return {
    id: row.prescriptionId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    businessUnit: row.businessUnit,
    ...(row.formulary === null ? {} : { formulary: row.formulary }),
    writtenAt: row.writtenAt.toISOString(),
    writtenVia: row.writtenVia as PrescriptionWire["writtenVia"],
    state: row.state as PrescriptionWire["state"],
    lines: row.lines.map(toPrescriptionLineWire),
    origin: row.origin as PrescriptionWire["origin"],
    ...(row.allergyAlert === null ? {} : { allergyAlert: row.allergyAlert }),
    ...(substitution === undefined ? {} : { substitution }),
    ...(row.dispensedAt === null ? {} : { dispensedAt: row.dispensedAt.toISOString() }),
    ...(row.cost === null ? {} : { cost: toMoney(row.cost) }),
    ...(row.outstandingBill === null ? {} : { outstandingBill: toMoney(row.outstandingBill) }),
  };
}

/** `GET /api/v1/prescriptions` — the prescription list, newest first. */
export function listPrescriptions(query: PrescriptionsQuery): Promise<PrescriptionWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findPrescriptions(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      return rows.map(toPrescriptionWire);
    },
    { facilityId },
  );
}

/** `GET /api/v1/drugs` — the active drug catalogue. */
export function listDrugs(): Promise<DrugWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findDrugs(tx, facilityId);
      return rows.map((row) => ({
        id: row.id,
        generic: row.generic,
        brand: row.brand,
        strength: row.strength,
        ...(row.form === null ? {} : { form: row.form }),
        ...(row.formulary === null ? {} : { formulary: row.formulary }),
        unit: row.unit,
        packSize: row.packSize,
        unitPrice: toMoney(row.unitPrice),
        requiresColdChain: row.requiresColdChain,
        controlled: row.controlled,
      }));
    },
    { facilityId },
  );
}

/** Stock-management view: includes expired and empty batches for reconciliation. */
export function listPharmacyStock(): Promise<PharmacyStockBatchWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await tx.drugBatch.findMany({
        where: { facilityId },
        orderBy: [{ expiryDate: "asc" }, { batchNo: "asc" }],
        include: { drug: { select: { generic: true, brand: true, strength: true, unit: true } } },
      });
      return rows.map((row) => ({
        id: row.id,
        drugId: row.drugId,
        generic: row.drug.generic,
        brand: row.drug.brand,
        strength: row.drug.strength,
        unit: row.drug.unit,
        batchNo: row.batchNo,
        expiry: row.expiryDate.toISOString().slice(0, 10),
        stock: row.stock,
        reserved: row.reserved,
        unitPrice: toMoney(row.unitPrice),
        supplier: row.supplier,
        receivedAt: row.receivedAt.toISOString(),
      }));
    },
    { facilityId },
  );
}

/** Receive stock into FEFO batches and append matching receipt ledger rows atomically. */
export function receiveDrugStock(input: ReceiveDrugStockInput): Promise<{
  received: Array<{ batchId: string; drugId: string; batchNo: string; quantity: number; balanceAfter: number }>;
}> {
  const actor = requireActor();
  assertPermission(actor.permissions, PERMISSIONS.PHARMACY_MANAGE_STOCK);
  const facilityId = actor.facilityId;

  return withTenantTransaction(async (tx) => {
    const drugIds = [...new Set(input.rows.map((row) => row.drugId))];
    const drugs = await tx.drug.findMany({
      where: { facilityId, id: { in: drugIds }, active: true },
      orderBy: [{ id: "asc" }],
    });
    const activeDrugIds = new Set(drugs.map((drug) => drug.id));
    const missingDrugId = drugIds.find((drugId) => !activeDrugIds.has(drugId));
    if (missingDrugId !== undefined) {
      throw new NotFoundError("Active drug", missingDrugId);
    }

    const received: Array<{
      batchId: string;
      drugId: string;
      batchNo: string;
      quantity: number;
      balanceAfter: number;
    }> = [];

    for (const row of input.rows) {
      const expiryDate = new Date(`${row.expiry}T00:00:00.000Z`);
      const existing = await tx.drugBatch.findFirst({
        where: { facilityId, drugId: row.drugId, batchNo: row.batchNo },
      });
      if (existing && existing.expiryDate.toISOString().slice(0, 10) !== row.expiry) {
        throw new ConflictError(
          `Batch ${row.batchNo} already exists for this drug with a different expiry date.`,
        );
      }

      const now = new Date();
      const batch = await tx.drugBatch.upsert({
        where: {
          facilityId_drugId_batchNo: {
            facilityId,
            drugId: row.drugId,
            batchNo: row.batchNo,
          },
        },
        create: {
          id: newId(),
          facilityId,
          drugId: row.drugId,
          batchNo: row.batchNo,
          expiryDate,
          stock: row.quantity,
          reserved: 0,
          unitPrice: row.unitPrice,
          supplier: row.supplier ?? null,
          receivedAt: now,
        },
        update: {
          stock: { increment: row.quantity },
          unitPrice: row.unitPrice,
          supplier: row.supplier ?? null,
        },
      });

      await tx.drugStockMove.create({
        data: {
          id: newId(),
          facilityId,
          drugId: row.drugId,
          batchId: batch.id,
          reason: "receipt",
          quantity: row.quantity,
          balanceAfter: batch.stock,
          referenceType: "stock_receipt",
          referenceId: null,
          performedById: actor.userId,
          notes: row.notes ?? null,
          occurredAt: now,
          createdAt: now,
        },
      });

      await writeAudit(tx, {
        action: "pharmacy.batch_received",
        entityType: "drug_batch",
        entityId: batch.id,
        businessId: row.batchNo,
        after: {
          drugId: row.drugId,
          batchNo: row.batchNo,
          expiry: row.expiry,
          received: row.quantity,
          balanceAfter: batch.stock,
          unitPrice: row.unitPrice,
          supplier: row.supplier ?? null,
        },
      });

      received.push({
        batchId: batch.id,
        drugId: row.drugId,
        batchNo: row.batchNo,
        quantity: row.quantity,
        balanceAfter: batch.stock,
      });
    }

    return { received };
  }, { facilityId });
}

export function createPrescription(input: CreatePrescriptionInput): Promise<PrescriptionWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
      if (!patient) throw new NotFoundError("Patient", input.patient);
      const ctx = currentContext();
      const now = new Date();
      const seq = await nextBusinessId(tx, ID_SERIES.PRESCRIPTION.key, ID_SERIES.PRESCRIPTION.period, now);
      const prescriptionId = formatBusinessId(ID_SERIES.PRESCRIPTION, now, seq);

      const row = await createPrescriptionRow(tx, {
        id: newId(),
        facility: { connect: { id: facilityId } },
        prescriptionId,
        patient: { connect: { id: patient.id } },
        businessUnit: input.businessUnit,
        writtenVia: input.writtenVia,
        state: "Open",
        origin: "Internal",
        writtenAt: now,
        allergyAlert: input.allergyAlert ?? null,
        ...(ctx?.actor?.userId ? { prescribedBy: { connect: { id: ctx.actor.userId } } } : {}),
        lines: {
          create: input.lines.map((line, idx) => ({
            id: newId(),
            facilityId,
            generic: line.generic,
            brand: line.brand,
            strength: line.strength,
            frequency: line.frequency,
            dose: line.dose ?? null,
            durationDays: line.durationDays,
            refillable: line.refillable,
            note: line.note ?? null,
            sortOrder: idx,
          })),
        },
      });

      await writeAudit(tx, {
        action: "pharmacy.prescription_created",
        entityType: "prescription",
        entityId: row.id,
        businessId: prescriptionId,
        after: { ...input },
      });

      return toPrescriptionWire(row);
    },
    { facilityId },
  );
}