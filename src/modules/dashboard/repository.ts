/**
 * Dashboard + alerts — repository.
 *
 * The service owns the transaction (`withReadTransaction`); this file owns the
 * query shapes. It reads the same tables the individual read modules do, but
 * never their repositories (§4.3 forbids importing another module's repository),
 * so the small row interfaces below are declared locally.
 *
 * ## Counts are `count`, not `findMany().length`
 *
 * Every pure scalar on the summary is a `prisma.count` — the dashboard sums
 * tables that grow without bound (claims, clinical tasks, charges), and loading
 * the rows to measure them would be the wrong query. Rows are fetched only where
 * a value is genuinely needed: the unbilled / outstanding money sums and the
 * three alert feeds, which need a patient's name.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** A `Decimal(18,2)` facade; the fake-db stores plain numbers. */
export interface DecimalLike {
  toNumber(): number;
}

export type MoneyValue = DecimalLike | number;

/** The patient fields an alert feed embeds (`emrId` + display name). */
export interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/* ------------------------------------------------------------- row shapes */

/** The four appointment booleans `dashboardCounts()` splits today's bookings on. */
export interface TodayAppointmentRow {
  checkedIn: boolean;
  state: string;
  walkIn: boolean;
}

/** The two encounter fields the summary classifies on. */
export interface EncounterStateRow {
  state: string;
  signedOff: boolean;
}

/** A live bed's cached status — the same cache directory's occupancy reads. */
export interface BedStatusRow {
  status: string;
}

/** An unbilled charge's amount, for `unbilledTotal`. */
export interface UnbilledLineRow {
  amount: MoneyValue;
}

/** An unpaid claim's amount, for `claimsOutstanding`. */
export interface OutstandingClaimRow {
  amount: MoneyValue;
}

/** The latest-reading feed: the score inputs plus the patient's identity. */
export interface VitalReadingRowWithPatient {
  recordedAt: Date;
  respiratoryRate: number;
  oxygenSaturation: number;
  temperature: number;
  systolic: number;
  diastolic: number;
  pulse: number;
  avpu: string;
  patient: { emrId: string; firstName: string; lastName: string };
}

/** An overdue task, with the fields the alert title/detail render. */
export interface OverdueTaskRow {
  id: string;
  category: string;
  interval: string;
  completedCount: number;
  taskCount: number;
  patient: { emrId: string; firstName: string; lastName: string };
}

/** A rejected lab request, with the fields the alert title/detail render. */
export interface RejectedLabRow {
  /** The `LAB/YY/MM/NNNN` business id — the wire's `id` on the alert. */
  labRequestId: string;
  rejectedReason: string | null;
  patient: { emrId: string; firstName: string; lastName: string };
}

/** An inbound admission, with the patient name the info alert joins. */
export interface InboundAdmissionRow {
  patient: { firstName: string; lastName: string };
}

const embeddedPatient = { select: { emrId: true, firstName: true, lastName: true } } as const;

const vitalInclude = { patient: embeddedPatient } satisfies Prisma.VitalReadingInclude;
const taskInclude = { patient: embeddedPatient } satisfies Prisma.ClinicalTaskInclude;
const labInclude = { patient: embeddedPatient } satisfies Prisma.LabRequestInclude;
const admissionInclude = { patient: embeddedPatient } satisfies Prisma.AdmissionInclude;

/* --------------------------------------------------------------- counts */

/** Today's bookings, narrowed to the three booleans `dashboardCounts()` filters. */
export function findAppointmentsToday(
  tx: Tx,
  where: Prisma.AppointmentWhereInput,
): Promise<Array<{ checkedIn: boolean; state: string; walkIn: boolean }>> {
  return tx.appointment.findMany({
    where,
    select: { checkedIn: true, state: true, walkIn: true },
  });
}

/** The open-encounter states, narrowed to `state` + `signedOff`. */
export function findEncountersByState(
  tx: Tx,
  where: Prisma.EncounterWhereInput,
): Promise<Array<{ state: string; signedOff: boolean }>> {
  return tx.encounter.findMany({
    where,
    select: { state: true, signedOff: true },
  });
}

/** Admitted-with-no-bed — the `idx_admissions_inbound` predicate. */
export function countInboundAdmissions(tx: Tx, where: Prisma.AdmissionWhereInput): Promise<number> {
  return tx.admission.count({ where });
}

/** The active beds, narrowed to the `status` the occupancy summary counts. */
export function findBedStatuses(
  tx: Tx,
  where: Prisma.BedWhereInput,
): Promise<Array<{ status: string }>> {
  return tx.bed.findMany({ where, select: { status: true } });
}

export function countLabRequests(tx: Tx, where: Prisma.LabRequestWhereInput): Promise<number> {
  return tx.labRequest.count({ where });
}

export function countImagingRequests(
  tx: Tx,
  where: Prisma.ImagingRequestWhereInput,
): Promise<number> {
  return tx.imagingRequest.count({ where });
}

export function countPrescriptions(tx: Tx, where: Prisma.PrescriptionWhereInput): Promise<number> {
  return tx.prescription.count({ where });
}

export function countProcedures(tx: Tx, where: Prisma.ProcedureRequestWhereInput): Promise<number> {
  return tx.procedureRequest.count({ where });
}

/** Unbilled, unvoided charge lines — `amount` only, for the queue total. */
export function findUnbilledLines(
  tx: Tx,
  where: Prisma.BillLineWhereInput,
): Promise<Array<{ amount: MoneyValue }>> {
  return tx.billLine.findMany({ where, select: { amount: true } });
}

export function countClaims(tx: Tx, where: Prisma.ClaimWhereInput): Promise<number> {
  return tx.claim.count({ where });
}

/** Every claim that is not `Paid` — `amount` only, for the outstanding total. */
export function findOutstandingClaims(
  tx: Tx,
  where: Prisma.ClaimWhereInput,
): Promise<Array<{ amount: MoneyValue }>> {
  return tx.claim.findMany({ where, select: { amount: true } });
}

export function countClinicalTasks(tx: Tx, where: Prisma.ClinicalTaskWhereInput): Promise<number> {
  return tx.clinicalTask.count({ where });
}

/* --------------------------------------------------------------- alerts */

/**
 * The latest non-voided reading per patient. Ordered `patientId ASC,
 * recordedAt DESC, id DESC` so the first row of each patient is the newest, and
 * ties on `recordedAt` are broken deterministically (the mock silently keeps
 * array order; the alert must not flap between equal-timestamp rows).
 */
export function findLatestVitals(
  tx: Tx,
  where: Prisma.VitalReadingWhereInput,
): Promise<Array<{
  recordedAt: Date;
  respiratoryRate: number;
  oxygenSaturation: number;
  temperature: number;
  systolic: number;
  diastolic: number;
  pulse: number;
  avpu: string;
  patient: { emrId: string; firstName: string; lastName: string };
}>> {
  return tx.vitalReading.findMany({
    where,
    orderBy: [{ patientId: "asc" }, { recordedAt: "desc" }, { id: "desc" }],
    include: vitalInclude,
  });
}

/** Overdue tasks, oldest first, patient embedded. */
export function findOverdueTasks(
  tx: Tx,
  where: Prisma.ClinicalTaskWhereInput,
): Promise<Array<{
  id: string;
  category: string;
  interval: string;
  completedCount: number;
  taskCount: number;
  patient: { emrId: string; firstName: string; lastName: string };
}>> {
  return tx.clinicalTask.findMany({
    where,
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    include: taskInclude,
  });
}

/** Rejected lab requests, oldest first, patient embedded. */
export function findRejectedLabRequests(
  tx: Tx,
  where: Prisma.LabRequestWhereInput,
): Promise<Array<{
  labRequestId: string;
  rejectedReason: string | null;
  patient: { emrId: string; firstName: string; lastName: string };
}>> {
  return tx.labRequest.findMany({
    where,
    orderBy: [{ requestedAt: "asc" }, { id: "asc" }],
    include: labInclude,
  });
}

/** Inbound admissions, oldest first, patient name embedded for the info alert. */
export function findInboundAdmissions(
  tx: Tx,
  where: Prisma.AdmissionWhereInput,
): Promise<Array<{ patient: { firstName: string; lastName: string } }>> {
  return tx.admission.findMany({
    where,
    orderBy: [{ requestedAt: "asc" }, { id: "asc" }],
    include: admissionInclude,
  });
}