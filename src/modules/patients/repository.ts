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