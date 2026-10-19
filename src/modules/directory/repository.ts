/**
 * Directory — repository.
 *
 * The service layer owns the transaction; the repository owns the query shapes.
 * Every read carries `facilityId` explicitly. Two queries bounce through the
 * `appointments` table (clinic departments, today's bookings) — the `select`
 * keeps them back to the two columns a reference list needs.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/* ------------------------------------------------------------- row shapes */

export interface ClinicRow {
  id: string;
  name: string;
  sortOrder: number;
}

export interface DepartmentOptionRow {
  id: string;
  name: string;
  sortOrder: number;
}

export interface ResourceRow {
  id: string;
  name: string;
  kind: string;
}

/** An `appointments` row narrowed to the `clinicId`/`department` pair. */
export interface AppointmentDepartmentRow {
  clinicId: string | null;
  department: string | null;
}

/** An `appointments` row narrowed to the resource it books. */
export interface ResourceBookingRow {
  roomResourceId: string | null;
}

export interface MedicalHistoryRow {
  id: string;
  condition: string;
  since: string;
  status: string;
  notes: string | null;
  recordedAt: Date;
  patient: { emrId: string };
}

export interface ReferralCompanyRow {
  id: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string | null;
}

export interface DrugBatchRow {
  id: string;
  batchNo: string;
  expiryDate: Date;
  stock: number;
  drug: { brand: string; unit: string };
}

export interface BedRow {
  status: string;
}

/* ---------------------------------------------------------------- queries */

export function findClinics(tx: Tx, facilityId: string): Promise<ClinicRow[]> {
  return tx.clinic.findMany({
    where: { facilityId, active: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

export function findActiveDepartments(
  tx: Tx,
  facilityId: string,
): Promise<DepartmentOptionRow[]> {
  return tx.department.findMany({
    where: { facilityId, active: true },
    select: { id: true, name: true, sortOrder: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

/** The distinct `clinicId`/`department` pairs among a facility's live bookings. */
export function findAppointmentDepartments(
  tx: Tx,
  facilityId: string,
): Promise<AppointmentDepartmentRow[]> {
  return tx.appointment.findMany({
    where: {
      facilityId,
      cancelledAt: null,
      clinicId: { not: null },
      department: { not: null },
    },
    select: { clinicId: true, department: true },
  });
}

export function findResources(tx: Tx, facilityId: string): Promise<ResourceRow[]> {
  return tx.resource.findMany({
    where: { facilityId, available: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

/** Non-cancelled appointments today that book a room, `startsAt` within `[from, to)`. */
export function findBookingsToday(
  tx: Tx,
  facilityId: string,
  from: Date,
  to: Date,
): Promise<ResourceBookingRow[]> {
  return tx.appointment.findMany({
    where: {
      facilityId,
      cancelledAt: null,
      roomResourceId: { not: null },
      startsAt: { gte: from, lt: to },
    },
    select: { roomResourceId: true },
  });
}

/**
 * A patient's current medical-history versions: not retired and the still-current
 * bitemporal slice (`effectiveTo` null). The `?patient=` value is prevalidated by
 * the schema as either an EMR id or a UUID; the EMR branch also requires the
 * patient to be live, so a deleted patient's history is not discoverable.
 */
export function findMedicalHistory(
  tx: Tx,
  facilityId: string,
  patient: string,
): Promise<MedicalHistoryRow[]> {
  const where: Prisma.MedicalHistoryEntryWhereInput = PATIENT_EMR_ID.test(patient)
    ? {
        facilityId,
        retiredAt: null,
        effectiveTo: null,
        patient: { emrId: patient, deletedAt: null },
      }
    : { facilityId, retiredAt: null, effectiveTo: null, patientId: patient };

  return tx.medicalHistoryEntry.findMany({
    where,
    orderBy: [{ since: "asc" }, { id: "asc" }],
    include: { patient: { select: { emrId: true } } },
  });
}

export function findReferralCompanies(tx: Tx, facilityId: string): Promise<ReferralCompanyRow[]> {
  return tx.referralCompany.findMany({
    where: { facilityId, active: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

/**
 * Dispenseable stock: expiring on or after `notBefore` (the start of the
 * facility's calendar day), with units on hand, from an active formulary line.
 * Sorted FEFO — a dispensary reads the earliest expiry first.
 */
export function findDrugBatches(tx: Tx, facilityId: string, notBefore: Date): Promise<DrugBatchRow[]> {
  return tx.drugBatch.findMany({
    where: {
      facilityId,
      expiryDate: { gte: notBefore },
      stock: { gt: 0 },
      drug: { active: true },
    },
    orderBy: [{ expiryDate: "asc" }, { batchNo: "asc" }],
    include: { drug: { select: { brand: true, unit: true } } },
  });
}

export function findBeds(tx: Tx, facilityId: string): Promise<BedRow[]> {
  return tx.bed.findMany({
    where: { facilityId, active: true },
    select: { status: true },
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

export function createMedicalHistoryRow(
  tx: Tx,
  data: Prisma.MedicalHistoryEntryUncheckedCreateInput,
): Promise<MedicalHistoryRow> {
  return tx.medicalHistoryEntry.create({
    data,
    include: { patient: { select: { emrId: true } } },
  });
}