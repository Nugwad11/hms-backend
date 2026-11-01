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
import { ID_SERIES } from "../../config/constants.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import { requireFacilityId } from "../../platform/db/request-context.js";
import { nextBusinessId, withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { createReferralRow, findReferrals, type ReferralRow } from "./repository.js";
import type { InboundReferralInput, ReferralWire } from "./schemas.js";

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

/**
 * `POST /api/v1/referrals/inbound` — creates an inbound referral from a partner or public partner link,
 * registering/attaching the patient with full records (vitals, diagnosis, treatments, prescriptions).
 */
export async function createInboundReferral(
  input: InboundReferralInput,
  overrideFacilityId?: string,
): Promise<ReferralWire> {
  const facilityId = overrideFacilityId || input.facilityId || requireFacilityId();

  return withTenantTransaction(
    async (tx) => {
      const now = new Date();

      // 1. Resolve or create referral company
      let companyId = input.companyId;
      if (!companyId) {
        const companyName = input.companyName?.trim() || "External Medical Centre";
        let existingCompany = await tx.referralCompany.findFirst({
          where: { facilityId, name: companyName },
        });
        if (!existingCompany) {
          existingCompany = await tx.referralCompany.create({
            data: {
              id: newId(),
              facilityId,
              name: companyName,
              contactPerson: input.referrerName,
              phone: input.phone,
              email: "partner@referral.external",
            },
          });
        }
        companyId = existingCompany.id;
      }

      // 2. Register patient if patient details provided
      let patientId: string | null = null;
      if (input.patient) {
        const seq = await nextBusinessId(tx, ID_SERIES.PATIENT.key, ID_SERIES.PATIENT.period, now);
        const emrId = formatBusinessId(ID_SERIES.PATIENT, now, seq);
        const dob = new Date(`${input.patient.dateOfBirth}T00:00:00.000Z`);

        const pRow = await tx.patient.create({
          data: {
            id: newId(),
            facilityId,
            emrId,
            firstName: input.patient.firstName.trim(),
            lastName: input.patient.lastName.trim(),
            dateOfBirth: dob,
            sex: input.patient.sex,
            phone: input.patient.phone?.trim() || null,
            email: input.patient.email?.trim() || null,
            bloodGroup: input.patient.bloodGroup?.trim() || null,
            address: input.patient.address?.trim() || null,
            billingProfile: input.patient.billingProfile,
            insurerName: input.patient.insurer?.trim() || null,
            policyNumber: input.patient.policyNumber?.trim() || null,
            creditLimit: 0,
            registeredAt: now,
            lastVisitAt: now,
          },
        });
        patientId = pRow.id;

        // Record initial vital reading if vitals provided
        if (input.vitals && Object.keys(input.vitals).length > 0) {
          let systolic = 120;
          let diastolic = 80;
          if (input.vitals.bloodPressure) {
            const parts = input.vitals.bloodPressure.split("/");
            if (parts.length === 2) {
              systolic = Number(parts[0]) || 120;
              diastolic = Number(parts[1]) || 80;
            }
          }
          await tx.vitalReading.create({
            data: {
              id: newId(),
              facilityId,
              patientId: pRow.id,
              recordedAt: now,
              recordedByName: input.referrerName,
              systolic,
              diastolic,
              pulse: input.vitals.pulse ?? 72,
              temperature: input.vitals.temperature ?? 36.8,
              respiratoryRate: input.vitals.respiratoryRate ?? 18,
              oxygenSaturation: input.vitals.spo2 ?? 98,
              avpu: "A",
              notes: "Imported from inbound referral",
            },
          });
        }
      }

      // 3. Serialize clinical package into referral reason
      const clinicalPackage: Record<string, unknown> = {};
      if (input.vitals) clinicalPackage.vitals = input.vitals;
      if (input.diagnosis) clinicalPackage.diagnosis = input.diagnosis;
      if (input.treatments) clinicalPackage.treatments = input.treatments;
      if (input.prescriptions) clinicalPackage.prescriptions = input.prescriptions;

      let reasonBody = `[Inbound - ${input.priority}] ${input.specialty ? `Specialty: ${input.specialty}. ` : ""}${input.reason}${input.clinicalNotes ? ` Notes: ${input.clinicalNotes}` : ""}`;
      if (Object.keys(clinicalPackage).length > 0) {
        reasonBody += `\n\n<!-- CLINICAL_DATA: ${JSON.stringify(clinicalPackage)} -->`;
      }

      const row = await createReferralRow(tx, {
        id: newId(),
        facilityId,
        companyId,
        patientId,
        referrerName: input.referrerName.trim(),
        phone: input.phone.trim(),
        reason: reasonBody,
        responseDueAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
      });

      await writeAudit(tx, {
        action: "referrals.received",
        entityType: "referral",
        entityId: row.id,
        after: input,
      });

      return toReferralWire(row);
    },
    { facilityId },
  );
}