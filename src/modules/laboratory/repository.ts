/**
 * Laboratory — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's lab list:
 *
 *   - `findLabRequests` — newest-first (`requestedAt DESC, id DESC`), the
 *     order `labsFor()` sorts the lab page into; `id DESC` breaks same-second
 *     ties so two requests logged together stay deterministic.
 *   - `findSpecimenTakers` — the batched `users` lookup for
 *     `specimenTakenById` (one `IN (...)` per request, never one per row),
 *     exactly inpatient's consultant pattern.
 *
 * Every read carries `facilityId` explicitly and resolves two relations in
 * one `include`: `patient` (the §1.2 `patientEmrId` / `patientName` embed)
 * and `results` (the contract's nested `result[]`), the latter filtered to
 * live rows (`voidedAt: null`) and ordered by `createdAt ASC` — a panel's
 * results read in the order the lab entered them. No `select` on the
 * request: the fake resolves includes structurally, and these rows are read
 * once per request into a shaped interface anyway.
 *
 * `specimenTakenById` has **no Prisma relation** (schema note: plain foreign
 * key), so it is resolved through its own read above rather than an include.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields the lab list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** One `lab_results` row as the wire reads it (already `voidedAt: null`). */
export interface LabResultRow {
  test: string;
  valueNumeric: number | null;
  valueText: string | null;
  unit: string | null;
  referenceRange: string | null;
  flag: string | null;
}

/** A `lab_requests` row as the wire reads it, patient + results embedded. */
export interface LabRequestRow {
  /** The row UUID — the wire never sees it (its `id` is `labRequestId`). */
  id: string;
  labRequestId: string;
  testName: string;
  panelName: string | null;
  businessUnit: string;
  orderedVia: string;
  requestedAt: Date;
  state: string;
  priority: string;
  specimenTakenAt: Date | null;
  specimenTakenById: string | null;
  specimenReceivedAt: Date | null;
  approvedAt: Date | null;
  rejectedReason: string | null;
  patient: EmbeddedPatient;
  results: LabResultRow[];
}

/** The `users` fields a composed staff display name needs. */
export interface SpecimenTakerRow {
  id: string;
  title: string | null;
  firstName: string;
  lastName: string;
}

const labRequestInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
  results: {
    where: { voidedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.LabRequestInclude;

/**
 * The lab list newest-first. `id DESC` breaks `requestedAt` ties so two
 * requests logged in the same instant still have a deterministic order.
 */
export function findLabRequests(tx: Tx, where: Prisma.LabRequestWhereInput): Promise<LabRequestRow[]> {
  return tx.labRequest.findMany({
    where,
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    include: labRequestInclude,
  });
}

/**
 * Batched taker lookup — one `IN (...)` per request, never one per row. An
 * empty id list short-circuits: `id: { in: [] }` would be a real query that
 * can only answer nothing.
 */
export function findSpecimenTakers(tx: Tx, ids: string[]): Promise<SpecimenTakerRow[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return tx.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true, firstName: true, lastName: true },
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

export function createLabRequestRow(
  tx: Tx,
  data: Prisma.LabRequestUncheckedCreateInput,
): Promise<LabRequestRow> {
  return tx.labRequest.create({
    data,
    include: labRequestInclude,
  });
}
