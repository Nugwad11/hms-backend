/**
 * Encounters — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); the repository
 * owns the query shapes. Every read carries `facilityId` explicitly, and the
 * three relations the wire needs — `patient` (for `patientEmrId`/`patientName`,
 * per §1.2's "embed `patientName` on every clinical list"), `clinic` and
 * `clinician` (a `User` whose display name the service composes) — are fetched
 * in one `include` so the list does not N+1.
 *
 * Unlike appointments, cancelled and completed encounters **do** surface here:
 * the encounters report renders all five states (its `?state=` pills filter the
 * full list client-side), and the mock export includes a `Cancelled` row.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** An `encounters` row exactly as this query reads it (relations attached). */
export interface EncounterRow {
  id: string;
  encounterId: string;
  encounterType: string;
  state: string;
  scheduledAt: Date;
  startedAt: Date | null;
  concludedAt: Date | null;
  currentStep: number;
  signedOff: boolean;
  primaryDiagnosis: string | null;
  referredTo: string | null;
  referredSpecialisation: string | null;
  patient: { emrId: string; firstName: string; lastName: string };
  clinic: { name: string } | null;
  clinician: { title: string | null; firstName: string; lastName: string } | null;
}

const encounterInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
  clinic: { select: { name: true } },
  clinician: { select: { title: true, firstName: true, lastName: true } },
} satisfies Prisma.EncounterInclude;

/**
 * The encounter queue. Fetched most-recent-first (`scheduledAt DESC, id DESC`);
 * the service re-orders into "open first" after mapping, keeping this query the
 * single canonical read.
 */
export function findEncounters(tx: Tx, where: Prisma.EncounterWhereInput): Promise<EncounterRow[]> {
  return tx.encounter.findMany({
    where,
    orderBy: [{ scheduledAt: "desc" }, { id: "desc" }],
    include: encounterInclude,
  });
}

/** One encounter by row id, with its relations — the shape `create` maps. */
export function findEncounterById(
  tx: Tx,
  facilityId: string,
  id: string,
): Promise<EncounterRow | null> {
  return tx.encounter.findFirst({ where: { id, facilityId }, include: encounterInclude });
}

export interface NewEncounterRecord {
  id: string;
  facilityId: string;
  encounterId: string;
  patientId: string;
  clinicId: string | null;
  clinicianId: string | null;
  encounterType: string;
  state: string;
  scheduledAt: Date;
  currentStep: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Inserts an encounter and returns it with the relations the wire embeds. */
export function createEncounterRow(tx: Tx, data: NewEncounterRecord): Promise<EncounterRow> {
  return tx.encounter.create({ data, include: encounterInclude });
}

/**
 * The lookup ladder `POST /encounters` uses to turn the two flexible references
 * into foreign keys: a patient by EMR id or UUID, a clinic by name or UUID, and
 * a clinician confirmed to belong to this facility.
 */
export function findPatientId(
  tx: Tx,
  where: Prisma.PatientWhereInput,
): Promise<{ id: string } | null> {
  return tx.patient.findFirst({ where, select: { id: true } });
}

export function findClinicIdByName(
  tx: Tx,
  facilityId: string,
  name: string,
): Promise<{ id: string } | null> {
  return tx.clinic.findFirst({ where: { facilityId, name }, select: { id: true } });
}

export function findClinicIdById(
  tx: Tx,
  facilityId: string,
  id: string,
): Promise<{ id: string } | null> {
  return tx.clinic.findFirst({ where: { facilityId, id }, select: { id: true } });
}

export function findStaffMembership(
  tx: Tx,
  facilityId: string,
  userId: string,
): Promise<{ userId: string } | null> {
  return tx.userFacility.findFirst({
    where: { userId, facilityId },
    select: { userId: true },
  });
}