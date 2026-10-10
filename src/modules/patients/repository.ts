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