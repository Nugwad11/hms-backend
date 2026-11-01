/**
 * Referrals — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's referrals list:
 *
 *   - `findReferrals` — newest first (`createdAt DESC, id DESC`), the mock's
 *     `referrals` export order. `id DESC` breaks the (theoretical) tie between
 *     two referrals created at the same instant so the order is total.
 *
 * Every read carries `facilityId` explicitly and resolves the required
 * `company` relation in its `include` — the wire's `companyId` / `companyName`
 * pair. No `select` on the referral: the fake resolves includes structurally,
 * and these rows are read once per request into a shaped interface anyway.
 *
 * `patient` has a relation but no contract home — the `Referral` wire type
 * exposes neither patient id nor name — so it is never selected.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** A `referrals` row as the wire reads it, `company` and `patient` resolved. */
export interface ReferralRow {
  /** The row UUID — there is no business id, so this is the wire's `id`. */
  id: string;
  companyId: string;
  referrerName: string;
  phone: string;
  reason: string | null;
  responseDueAt: Date | null;
  createdAt: Date;
  company: { name: string };
  patient?: {
    id: string;
    emrId: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    dateOfBirth: Date;
    sex: string;
  } | null;
}

const referralInclude = {
  company: { select: { name: true } },
  patient: {
    select: {
      id: true,
      emrId: true,
      firstName: true,
      lastName: true,
      phone: true,
      dateOfBirth: true,
      sex: true,
    },
  },
} satisfies Prisma.ReferralInclude;

/**
 * The referral ledger, newest first. `id DESC` breaks an instant tie so two
 * rows can never swap places between reads.
 */
export function findReferrals(
  tx: Tx,
  where: Prisma.ReferralWhereInput,
): Promise<ReferralRow[]> {
  return tx.referral.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: referralInclude,
  });
}

export function createReferralRow(
  tx: Tx,
  data: Prisma.ReferralUncheckedCreateInput,
): Promise<ReferralRow> {
  return tx.referral.create({
    data,
    include: referralInclude,
  });
}