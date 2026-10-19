/**
 * Pharmacy — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. Two reads serve the pharmacy surface:
 *
 *   - `findPrescriptions` — newest-first (`writtenAt DESC, id DESC`), the
 *     order `prescriptionsFor()` sorts the regimen tab and the pharmacy page
 *     into; `id DESC` breaks same-instant ties so two prescriptions written
 *     together stay deterministic. One `include` resolves the embedded patient
 *     and the line items in their configured order (`sortOrder ASC, id ASC`).
 *   - `findDrugs` — the active catalogue, ordered generic → brand → strength,
 *     `id` last so the order is total.
 *
 * Every read carries `facilityId` explicitly (the fake does not apply the
 * tenant extension). `patient.select` deliberately omits `deletedAt`: the
 * `?patient=` EMR branch filters on it in the `where`, where it belongs.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** A `Decimal(18,2)` facade; the fake-db stores plain numbers. */
export interface DecimalLike {
  toNumber(): number;
}

export type MoneyValue = DecimalLike | number;

/* ------------------------------------------------------------- row shapes */

/** The patient fields the prescription list embeds. */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** A `prescription_lines` row as the nested include returns it. */
export interface PrescriptionLineRow {
  /** The row UUID — the wire never sees a fabricated line number. */
  id: string;
  generic: string;
  brand: string;
  strength: string;
  frequency: string;
  dose: string | null;
  durationDays: number;
  refillable: boolean;
  note: string | null;
  sortOrder: number;
}

/** A `prescriptions` row as the wire reads it, patient + lines embedded. */
export interface PrescriptionRow {
  /** The row UUID — the wire never sees it (its `id` is `prescriptionId`). */
  id: string;
  prescriptionId: string;
  businessUnit: string;
  formulary: string | null;
  writtenAt: Date;
  writtenVia: string;
  state: string;
  origin: string;
  allergyAlert: string | null;
  substitutionFrom: string | null;
  substitutionTo: string | null;
  substitutionReason: string | null;
  substitutedAt: Date | null;
  dispensedAt: Date | null;
  cost: MoneyValue | null;
  outstandingBill: MoneyValue | null;
  patient: EmbeddedPatient;
  lines: PrescriptionLineRow[];
}

const prescriptionInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
  lines: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
} satisfies Prisma.PrescriptionInclude;

/* ---------------------------------------------------------------- queries */

/**
 * The prescription list newest-first. `id DESC` breaks `writtenAt` ties so two
 * prescriptions written in the same instant still have a deterministic order.
 */
export function findPrescriptions(
  tx: Tx,
  where: Prisma.PrescriptionWhereInput,
): Promise<PrescriptionRow[]> {
  return tx.prescription.findMany({
    where,
    orderBy: [{ writtenAt: "desc" }, { id: "desc" }],
    include: prescriptionInclude,
  });
}

/** A `drugs` row as the catalogue reads it (no relations needed). */
export interface DrugRow {
  id: string;
  generic: string;
  brand: string;
  strength: string;
  form: string | null;
  formulary: string | null;
  unit: string;
  packSize: number;
  unitPrice: MoneyValue;
  requiresColdChain: boolean;
  controlled: boolean;
}

/**
 * The active drug catalogue. `active: true` mirrors the rule the drug-batch
 * list applies through its related drug, so a retired formulary line is
 * neither dispensable nor prescribable.
 */
export function findDrugs(tx: Tx, facilityId: string): Promise<DrugRow[]> {
  return tx.drug.findMany({
    where: { facilityId, active: true },
    orderBy: [{ generic: "asc" }, { brand: "asc" }, { strength: "asc" }, { id: "asc" }],
  });
}

export function findPatientByEmrOrId(
  tx: Tx,
  facilityId: string,
  patient: string,
): Promise<{ id: string; emrId: string; firstName: string; lastName: string } | null> {
  const isEmr = /^EMR\/\d{2}\/\d{2}\/\d{4}$/.test(patient);
  return tx.patient.findFirst({
    where: isEmr
      ? { facilityId, emrId: patient, deletedAt: null }
      : { facilityId, id: patient, deletedAt: null },
    select: { id: true, emrId: true, firstName: true, lastName: true },
  });
}

export function createPrescriptionRow(
  tx: Tx,
  data: Prisma.PrescriptionCreateInput,
): Promise<PrescriptionRow> {
  return tx.prescription.create({
    data,
    include: prescriptionInclude,
  });
}