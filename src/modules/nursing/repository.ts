/**
 * Nursing — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. Five reads serve §1.2's five nursing lists:
 *
 *   - `findVitalReadings`  — newest-first (`recordedAt DESC, id DESC`), the
 *     order `vitalsFor()` sorts the observation chart into.
 *   - `findClinicalTasks`  — `startsAt DESC, id DESC`; the service then
 *     stable-sorts by status rank (the clinical-tasks page's second key is
 *     `startTime` descending, which this order already is).
 *   - `findMarEntries`     — `dueAt ASC, id ASC`, the order `marFor()` hands
 *     the MAR chart: doses read down the day in time order.
 *   - `findFluidEntries`   — `recordedAt ASC, id ASC` — a balance chart is
 *     written chronologically, entries accumulating as the shift goes on.
 *   - `findSpecialEvents`  — newest-first (`at DESC, id DESC`), the order
 *     `specialEventsFor()` reports a patient's events in.
 *
 * Every read carries `facilityId` explicitly and embeds `patient` in one
 * `include` (§1.2: `patientName` on every clinical list), so a list never
 * N+1s. No `select`: the fake resolves includes structurally, and these rows
 * are read once per request into a shaped interface anyway.
 *
 * None of the five models has a business-id column (§1.6's table lists no
 * format for them), so each row's UUID is the wire `id`.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields every clinical list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** A `vital_readings` row as the wire reads it, patient embedded. */
export interface VitalReadingRow {
  id: string;
  recordedAt: Date;
  recordedByName: string | null;
  respiratoryRate: number;
  oxygenSaturation: number;
  temperature: number;
  systolic: number;
  diastolic: number;
  pulse: number;
  avpu: string;
  patient: EmbeddedPatient;
}

/** A `clinical_tasks` row as the wire reads it, patient embedded. */
export interface ClinicalTaskRow {
  id: string;
  category: string;
  taskCount: number;
  interval: string;
  startsAt: Date;
  completedCount: number;
  lastReading: string | null;
  status: string;
  patient: EmbeddedPatient;
}

/** A `mar_entries` row as the wire reads it, patient embedded. */
export interface MarEntryRow {
  id: string;
  drug: string;
  strength: string | null;
  frequency: string;
  route: string;
  dueAt: Date;
  status: string;
  doseGiven: string | null;
  notAdministeredReason: string | null;
  comment: string | null;
  prn: boolean;
  timesGiven: number;
  patient: EmbeddedPatient;
}

/** A `fluid_entries` row as the wire reads it, patient embedded. */
export interface FluidEntryRow {
  id: string;
  direction: string;
  route: string;
  volumeMl: number;
  recordedAt: Date;
  recordedByName: string | null;
  patient: EmbeddedPatient;
}

/**
 * A `special_events` row as the wire reads it. `patient` is **nullable**: the
 * schema models ward-level events with `patientId` null (§1.5 gap 4), and the
 * relation resolves to null rather than to a row.
 */
export interface SpecialEventRow {
  id: string;
  title: string;
  details: string;
  at: Date;
  recordedByName: string;
  patient: EmbeddedPatient | null;
}

const vitalReadingInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.VitalReadingInclude;

/** The same `patient` embed the other four reads carry, one include each. */
const clinicalTaskInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.ClinicalTaskInclude;

const marEntryInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.MarEntryInclude;

const fluidEntryInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.FluidEntryInclude;

const specialEventInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.SpecialEventInclude;

/**
 * Vitals newest-first. `id DESC` breaks `recordedAt` ties so two readings
 * taken in the same instant still have a deterministic order.
 */
export function findVitalReadings(tx: Tx, where: Prisma.VitalReadingWhereInput): Promise<VitalReadingRow[]> {
  return tx.vitalReading.findMany({
    where,
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    include: vitalReadingInclude,
  });
}

/** Tasks in start order, newest first; the service applies the page's rank. */
export function findClinicalTasks(tx: Tx, where: Prisma.ClinicalTaskWhereInput): Promise<ClinicalTaskRow[]> {
  return tx.clinicalTask.findMany({
    where,
    orderBy: [{ startsAt: "desc" }, { id: "desc" }],
    include: clinicalTaskInclude,
  });
}

/** MAR doses in due order — the chart reads down the day. */
export function findMarEntries(tx: Tx, where: Prisma.MarEntryWhereInput): Promise<MarEntryRow[]> {
  return tx.marEntry.findMany({
    where,
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
    include: marEntryInclude,
  });
}

/** Fluid entries chronologically — the balance chart accumulates in time order. */
export function findFluidEntries(tx: Tx, where: Prisma.FluidEntryWhereInput): Promise<FluidEntryRow[]> {
  return tx.fluidEntry.findMany({
    where,
    orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
    include: fluidEntryInclude,
  });
}

/** Events newest-first, `id DESC` breaking `at` ties. */
export function findSpecialEvents(tx: Tx, where: Prisma.SpecialEventWhereInput): Promise<SpecialEventRow[]> {
  return tx.specialEvent.findMany({
    where,
    orderBy: [{ at: "desc" }, { id: "desc" }],
    include: specialEventInclude,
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

export function createClinicalTaskRow(
  tx: Tx,
  data: Prisma.ClinicalTaskUncheckedCreateInput,
): Promise<ClinicalTaskRow> {
  return tx.clinicalTask.create({
    data,
    include: clinicalTaskInclude,
  });
}

export function createSpecialEventRow(
  tx: Tx,
  data: Prisma.SpecialEventUncheckedCreateInput,
): Promise<SpecialEventRow> {
  return tx.specialEvent.create({
    data,
    include: specialEventInclude,
  });
}

export function createMarEntryRow(
  tx: Tx,
  data: Prisma.MarEntryUncheckedCreateInput,
): Promise<MarEntryRow> {
  return tx.marEntry.create({
    data,
    include: marEntryInclude,
  });
}
