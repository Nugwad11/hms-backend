/**
 * Referrals — service.
 *
 * §1.2's referrals read surface, one plain `{ data }` list (the page shows the
 * whole ledger and filters client-side):
 *
 *   GET /referrals → referrals newest-created first
 *
 * ## Wire `id` is the row UUID
 *
 * `referrals` has no business-id column — §1.6 registers no referral id series,
 * and the mock's `RF-01` was a placeholder. The row UUID is therefore the
 * contract's `id`, unlike the business-id lists (`PT/…`, `MR/…`, `LAB/…`).
 *
 * ## `companyId` / `companyName` come from the required relation
 *
 * The company is not nullable (`companyId` is a required FK), so every wire row
 * carries both fields; there is no "unknown company" fallback to build.
 *
 * The contract carries no patient, reason, response window or response notes,
 * so none are read — see `schemas.ts`.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { findReferrals, type ReferralRow } from "./repository.js";
import type { ReferralWire } from "./schemas.js";

function toReferralWire(row: ReferralRow): ReferralWire {
  return {
    id: row.id,
    companyId: row.companyId,
    companyName: row.company.name,
    referrerName: row.referrerName,
    phone: row.phone,
    createdAt: row.createdAt.toISOString(),
    reason: row.reason,
    responseDueAt: row.responseDueAt ? row.responseDueAt.toISOString() : null,
    patient: row.patient
      ? {
          id: row.patient.id,
          emrId: row.patient.emrId,
          firstName: row.patient.firstName,
          lastName: row.patient.lastName,
          phone: row.patient.phone,
          dateOfBirth:
            row.patient.dateOfBirth instanceof Date
              ? row.patient.dateOfBirth.toISOString().slice(0, 10)
              : String(row.patient.dateOfBirth).slice(0, 10),
          sex: row.patient.sex,
        }
      : null,
  };
}

/** `GET /api/v1/referrals` — the referral ledger, newest first. */
export function listReferrals(): Promise<ReferralWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findReferrals(tx, { facilityId });
      return rows.map(toReferralWire);
    },
    { facilityId },
  );
}