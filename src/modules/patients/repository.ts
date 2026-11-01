/**
 * Patients — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); the repository
 * owns the query shapes. Both read paths carry `facilityId` in the `where`
 * explicitly — the Prisma tenant extension would inject the same value, and
 * stating it makes the tenant scope of every read auditable in one place.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** A `Decimal(18,2)` facade; the fake-db stores plain numbers. */
export interface DecimalLike {
  toNumber(): number;
}

export type MoneyValue = DecimalLike | number;

/** A `patients` row exactly as these queries read it (with allergens attached). */
export interface PatientRow {
  id: string;
  facilityId: string;
  emrId: string;
  firstName: string;
  lastName: string;
  dateOfBirth: Date;
  sex: string;
  phone: string | null;
  email: string | null;
  bloodGroup: string | null;
  billingProfile: string;
  insurerName: string | null;
  policyNumber: string | null;
  outstandingBalance: MoneyValue;
  creditLimit: MoneyValue;
  registeredAt: Date;
  lastVisitAt: Date | null;
  deletedAt: Date | null;
  allergens: AllergenRow[];
}

/** An `allergens` row as the `include` below returns it. */
export interface AllergenRow {
  id: string;
  facilityId: string;
  patientId: string;
  category: string;
  allergen: string;
  reaction: string | null;
  severity: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  enteredAt: Date;
  retiredAt: Date | null;
}

/**
 * ADR-014 — "current" means effective now and not retired. Applied as the
 * `include` filter so a GET never surfaces a superseded or future allergen.
 */
export function currentAllergenWhere(now: Date): Prisma.AllergenWhereInput {
  return {
    AND: [
      { effectiveFrom: { lte: now } },
      { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      { retiredAt: null },
    ],
  };
}

const allergensInclude = (now: Date) => ({
  include: {
    allergens: {
      where: currentAllergenWhere(now),
      orderBy: { effectiveFrom: "asc" as const },
    },
  },
});

/** Fetch one live patient by EMR id within the facility. */
export function findByEmrId(
  tx: Tx,
  facilityId: string,
  emrId: string,
  now: Date,
): Promise<PatientRow | null> {
  return tx.patient.findFirst({
    where: { facilityId, emrId, deletedAt: null },
    ...allergensInclude(now),
  });
}

/** Fetch one keyset page of live patients, `take` rows ("limit + 1" by the caller). */
export function findPage(
  tx: Tx,
  options: {
    where: Prisma.PatientWhereInput;
    orderBy: Array<Prisma.PatientOrderByWithRelationInput>;
    take: number;
  },
  now: Date,
): Promise<PatientRow[]> {
  return tx.patient.findMany({
    ...options,
    ...allergensInclude(now),
  });
}

/**
 * A `patients` row read for search. The hits never need the allergens include
 * (a search result shows demographics, not history), so it is deliberately
 * omitted here.
 */
export type PatientSearchRow = Omit<PatientRow, "allergens">;

/**
 * Candidate rows for search — the substring family the ranking ladder can
 * score (§7.4). Everything a score above zero needs *is* a field containing
 * `q`: the highest tier (100/80) keys on `emrId`, the phone tier (70) on
 * `phone`, and the name tiers (60/50/40) all imply `firstName`/`lastName`
 * containment (a token that starts with `q` contains `q`, so the 40 tier can
 * never outrun the body of candidates). Postgres's pg_trgm similarity
 * (`full_name % q`) would additionally admit near-miss typos, but Prisma cannot
 * express that operator — the divergence is recorded in `BUILD_STATUS.md`.
 */
import { newId } from "../../shared/ids.js";

export function createPatientRow(
  tx: Tx,
  data: {
    facilityId: string;
    emrId: string;
    firstName: string;
    lastName: string;
    middleName?: string | null;
    dateOfBirth: Date;
    sex: string;
    phone?: string | null;
    email?: string | null;
    bloodGroup?: string | null;
    address?: string | null;
    city?: string | null;
    state?: string | null;
    country?: string;
    billingProfile: string;
    insurerName?: string | null;
    policyNumber?: string | null;
    creditLimit?: number;
    notes?: string | null;
  },
  now: Date,
): Promise<PatientRow> {
  const id = newId();
  return tx.patient.create({
    data: {
      id,
      facilityId: data.facilityId,
      emrId: data.emrId,
      firstName: data.firstName,
      lastName: data.lastName,
      middleName: data.middleName || null,
      dateOfBirth: data.dateOfBirth,
      sex: data.sex,
      phone: data.phone || null,
      email: data.email || null,
      bloodGroup: data.bloodGroup || null,
      address: data.address || null,
      city: data.city || null,
      state: data.state || null,
      country: data.country ?? "NG",
      billingProfile: data.billingProfile,
      insurerName: data.insurerName || null,
      policyNumber: data.policyNumber || null,
      creditLimit: data.creditLimit ?? 0,
      outstandingBalance: 0,
      registeredAt: now,
      notes: data.notes || null,
    },
    ...allergensInclude(now),
  });
}

export function searchCandidates(
  tx: Tx,
  facilityId: string,
  q: string,
): Promise<PatientSearchRow[]> {
  return tx.patient.findMany({
    where: {
      facilityId,
      deletedAt: null,
      OR: [
        { emrId: { contains: q, mode: "insensitive" } },
        { phone: { contains: q } },
        { firstName: { contains: q, mode: "insensitive" } },
        { lastName: { contains: q, mode: "insensitive" } },
      ],
    },
  });
}

export function updatePatientRow(
  tx: Tx,
  facilityId: string,
  emrId: string,
  data: Prisma.PatientUpdateInput,
  now: Date,
): Promise<PatientRow | null> {
  return tx.patient.update({
    where: { facilityId_emrId: { facilityId, emrId } },
    data,
    ...allergensInclude(now),
  });
}

export function deletePatientRow(
  tx: Tx,
  facilityId: string,
  emrId: string,
  now: Date,
): Promise<PatientRow | null> {
  return tx.patient.update({
    where: { facilityId_emrId: { facilityId, emrId } },
    data: { deletedAt: now },
    ...allergensInclude(now),
  });
}

export interface VitalReadingRowResult {
  id: string;
  temperature: number | null;
  pulse: number | null;
  systolicBp: number | null;
  diastolicBp: number | null;
  respiratoryRate: number | null;
  spo2: number | null;
  avpu: string | null;
  weightKg: number | null;
  heightCm: number | null;
  painScore: number | null;
  recordedAt: Date;
  recordedByName: string | null;
}

export async function createVitalReadingRow(
  tx: Tx,
  facilityId: string,
  patientId: string,
  data: {
    temperature?: number | null | undefined;
    pulse?: number | null | undefined;
    systolicBp?: number | null | undefined;
    diastolicBp?: number | null | undefined;
    respiratoryRate?: number | null | undefined;
    spo2?: number | null | undefined;
    avpu?: string | null | undefined;
    weightKg?: number | null | undefined;
    heightCm?: number | null | undefined;
    painScore?: number | null | undefined;
    notes?: string | null | undefined;
  },
  actor: { userId?: string | null | undefined; displayName?: string | null | undefined },
  now: Date,
): Promise<VitalReadingRowResult> {
  const id = newId();
  const notesParts: string[] = [];
  if (data.weightKg != null) notesParts.push(`Weight: ${data.weightKg}kg`);
  if (data.heightCm != null) notesParts.push(`Height: ${data.heightCm}cm`);
  if (data.notes) notesParts.push(data.notes);
  const combinedNotes = notesParts.length > 0 ? notesParts.join(" | ") : null;

  const row = await tx.vitalReading.create({
    data: {
      id,
      facilityId,
      patientId,
      temperature: data.temperature ?? 36.5,
      pulse: data.pulse ?? 72,
      systolic: data.systolicBp ?? 120,
      diastolic: data.diastolicBp ?? 80,
      respiratoryRate: data.respiratoryRate ?? 16,
      oxygenSaturation: data.spo2 ?? 98,
      avpu:
        data.avpu === "Alert"
          ? "A"
          : data.avpu === "Voice"
            ? "V"
            : data.avpu === "Pain"
              ? "P"
              : data.avpu === "Unresponsive"
                ? "U"
                : (data.avpu ?? "A"),
      painScore: data.painScore ?? null,
      notes: combinedNotes,
      recordedById: actor.userId ?? null,
      recordedByName: actor.displayName ?? null,
      recordedAt: now,
    },
  });
  return {
    id: row.id,
    temperature: data.temperature ?? row.temperature,
    pulse: data.pulse ?? row.pulse,
    systolicBp: data.systolicBp ?? row.systolic,
    diastolicBp: data.diastolicBp ?? row.diastolic,
    respiratoryRate: data.respiratoryRate ?? row.respiratoryRate,
    spo2: data.spo2 ?? row.oxygenSaturation,
    avpu: data.avpu ?? row.avpu,
    weightKg: data.weightKg ?? null,
    heightCm: data.heightCm ?? null,
    painScore: row.painScore,
    recordedAt: row.recordedAt,
    recordedByName: row.recordedByName,
  };
}

export async function createAllergenRow(
  tx: Tx,
  facilityId: string,
  patientId: string,
  data: {
    category: string;
    allergen: string;
    reaction?: string | null | undefined;
    severity: string;
  },
  now: Date,
): Promise<AllergenRow> {
  const id = newId();
  return tx.allergen.create({
    data: {
      id,
      facilityId,
      patientId,
      category: data.category,
      allergen: data.allergen,
      reaction: data.reaction ?? null,
      severity: data.severity,
      effectiveFrom: now,
      enteredAt: now,
    },
  });
}

export async function recordPatientPaymentRow(
  tx: Tx,
  facilityId: string,
  patient: { id: string; outstandingBalance: DecimalLike | number },
  data: {
    amount: number;
    method: string;
    reference?: string | null | undefined;
    notes?: string | null | undefined;
  },
  actor: { userId?: string | null | undefined },
  now: Date,
): Promise<{ paymentId: string; reference: string; newBalance: number }> {
  const id = newId();
  const reference =
    data.reference?.trim() ||
    `PAY/${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/${Math.floor(1000 + Math.random() * 9000)}`;

  await tx.payment.create({
    data: {
      id,
      facilityId,
      patientId: patient.id,
      amount: data.amount,
      method: data.method,
      reference,
      receivedById: actor.userId ?? null,
      receivedAt: now,
      createdAt: now,
    },
  });

  const currentOutstanding =
    typeof patient.outstandingBalance === "number"
      ? patient.outstandingBalance
      : patient.outstandingBalance.toNumber();
  const newBalance = Math.max(0, currentOutstanding - data.amount);

  await tx.patient.update({
    where: { id: patient.id },
    data: {
      outstandingBalance: newBalance,
      totalPaid: { increment: data.amount },
      lastVisitAt: now,
    },
  });

  return { paymentId: id, reference, newBalance };
}

export async function createPatientReferralRow(
  tx: Tx,
  facilityId: string,
  patientId: string,
  data: {
    type: string;
    targetSpecialty?: string | null | undefined;
    targetFacility?: string | null | undefined;
    priority: string;
    referralReason: string;
    clinicalNotes?: string | null | undefined;
    vitals?: {
      bloodPressure?: string | null | undefined;
      pulse?: number | null | undefined;
      temperature?: number | null | undefined;
      respiratoryRate?: number | null | undefined;
      spo2?: number | null | undefined;
    } | null | undefined;
    diagnosis?: string | null | undefined;
    treatments?: string | null | undefined;
    prescriptions?: string | null | undefined;
  },
  actor: { displayName?: string | null | undefined },
  now: Date,
): Promise<{ id: string; referralReason: string; createdAt: Date }> {
  const id = newId();
  let company = await tx.referralCompany.findFirst({
    where: { facilityId },
  });
  if (!company) {
    company = await tx.referralCompany.create({
      data: {
        id: newId(),
        facilityId,
        name: data.targetFacility?.trim() || "Hospital Referral Service",
        contactPerson: actor.displayName ?? "Medical Staff",
        phone: "+234 1 000 0000",
        email: "referrals@hospital.internal",
      },
    });
  }

  // Format clinical snapshot package into the reason field with structured JSON metadata
  const clinicalPackage: Record<string, unknown> = {};
  if (data.vitals) clinicalPackage.vitals = data.vitals;
  if (data.diagnosis) clinicalPackage.diagnosis = data.diagnosis;
  if (data.treatments) clinicalPackage.treatments = data.treatments;
  if (data.prescriptions) clinicalPackage.prescriptions = data.prescriptions;

  let reasonBody = `[${data.type} - ${data.priority}] ${data.targetSpecialty ? `Specialty: ${data.targetSpecialty}. ` : ""}${data.referralReason}${data.clinicalNotes ? ` Notes: ${data.clinicalNotes}` : ""}`;
  if (Object.keys(clinicalPackage).length > 0) {
    reasonBody += `\n\n<!-- CLINICAL_DATA: ${JSON.stringify(clinicalPackage)} -->`;
  }

  const row = await tx.referral.create({
    data: {
      id,
      facilityId,
      companyId: company.id,
      patientId,
      referrerName: actor.displayName ?? "Attending Clinician",
      phone: company.phone,
      reason: reasonBody,
      responseDueAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    },
  });

  return {
    id: row.id,
    referralReason: row.reason ?? data.referralReason,
    createdAt: row.createdAt,
  };
}