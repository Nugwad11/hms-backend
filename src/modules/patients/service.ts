/**
 * Patients — service.
 *
 * Two read endpoints, both tenant-scoped and both inside a read transaction
 * (`SET LOCAL app.current_facility` + `readOnly`) so the RLS policies see the
 * right tenant. The tenant comes from the ambient request context
 * (`requireFacilityId()`), set by `authenticate` from the token's `fac` claim.
 */
import { NotFoundError } from "../../platform/errors/index.js";
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { keysetWhere, toEnvelope, type Paginated, type SortField } from "../../shared/pagination.js";
import {
  type PatientSearchRow,
  findByEmrId,
  findPage,
  searchCandidates,
  type AllergenRow,
  type MoneyValue,
  type PatientRow,
} from "./repository.js";
import type {
  AllergenWire,
  PatientListQuery,
  PatientSearchHitWire,
  PatientSearchQuery,
  PatientWire,
} from "./schemas.js";

/**
 * Newest registration first, `id` ascending as the stable tiebreaker. The
 * cursor therefore carries `[registeredAt, id]`, and `keysetWhere` builds the
 * two-branch disjunction the fake-db and a real `OR` both answer.
 */
const PATIENT_ORDER: readonly SortField[] = [
  { field: "registeredAt", direction: "desc" },
  { field: "id", direction: "asc", unique: true },
];

/** `@db.Date` arrives at midnight UTC; project the calendar date, not a zone. */
function dateOnly(value: Date): string {
  const yyyy = String(value.getUTCFullYear()).padStart(4, "0");
  const mm = String(value.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(value.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function toMoney(value: MoneyValue): number {
  return typeof value === "number" ? value : value.toNumber();
}

function toAllergenWire(row: AllergenRow): AllergenWire {
  return {
    id: row.id,
    category: row.category as AllergenWire["category"],
    allergen: row.allergen,
    reaction: row.reaction,
    severity: row.severity as AllergenWire["severity"],
    recordedAt: row.enteredAt.toISOString(),
  };
}

function toPatientWire(row: PatientRow): PatientWire {
  return {
    emrId: row.emrId,
    firstName: row.firstName,
    lastName: row.lastName,
    dateOfBirth: dateOnly(row.dateOfBirth),
    sex: row.sex as PatientWire["sex"],
    phone: row.phone,
    email: row.email,
    bloodGroup: row.bloodGroup,
    billingProfile: row.billingProfile as PatientWire["billingProfile"],
    // Optional in the contract: omit, do not send null.
    ...(row.insurerName === null ? {} : { insurer: row.insurerName }),
    ...(row.policyNumber === null ? {} : { policyNumber: row.policyNumber }),
    outstandingBalance: toMoney(row.outstandingBalance),
    creditLimit: toMoney(row.creditLimit),
    registeredAt: row.registeredAt.toISOString(),
    ...(row.lastVisitAt === null ? {} : { lastVisit: row.lastVisitAt.toISOString() }),
    allergens: row.allergens.map(toAllergenWire),
  };
}

/** `GET /api/v1/patients` — cursor-paginated, newest registered first. */
export function listPatients(query: PatientListQuery): Promise<Paginated<PatientWire>> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const now = new Date();
      const base: Record<string, unknown> = { facilityId, deletedAt: null };
      const where = keysetWhere(base, PATIENT_ORDER, query.cursor);
      const rows = await findPage(
        tx,
        {
          where: where ?? base,
          orderBy: PATIENT_ORDER.map((f) => ({ [f.field]: f.direction })),
          take: query.limit + 1,
        },
        now,
      );
      const envelope = toEnvelope({
        rows,
        limit: query.limit,
        orderBy: [...PATIENT_ORDER],
        sortValuesOf: (row) => [row.registeredAt.toISOString(), row.id],
      });
      return { ...envelope, data: envelope.data.map(toPatientWire) };
    },
    { facilityId },
  );
}

/** `GET /api/v1/patients/:emrId` — full profile, live allergens only. */
export function getPatient(emrId: string): Promise<PatientWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const row = await findByEmrId(tx, facilityId, emrId, new Date());
      if (row === null) throw new NotFoundError("Patient", emrId);
      return toPatientWire(row);
    },
    { facilityId },
  );
}

/* ----------------------------------------------------------- patient search */

/** The combobox's 8-result cap (§7.4). */
const SEARCH_LIMIT = 8;
/** Phone queries shorter than this never score as phone matches. */
const PHONE_QUERY_MIN_LENGTH = 4;

/** Whitespace-normalised — the form both stored phone variants share a tail in. */
function phoneQuery(value: string): string {
  return value.replace(/\s+/g, "");
}

/** Whole completed years between two calendar dates (UTC), clamped at 0. */
function ageOn(dateOfBirth: Date, on: Date): number {
  const beforeBirthday =
    on.getUTCMonth() < dateOfBirth.getUTCMonth() ||
    (on.getUTCMonth() === dateOfBirth.getUTCMonth() && on.getUTCDate() < dateOfBirth.getUTCDate());
  return Math.max(0, on.getUTCFullYear() - dateOfBirth.getUTCFullYear() - (beforeBirthday ? 1 : 0));
}

/**
 * The §7.4 ranking cascade — each `if` is the next lower tier, so the first
 * `return` wins. Tier 6 (a name token starting with the query, 40) is scored
 * for completeness, but in practice unreachable: a token that starts with `q`
 * contains `q`, which tier 5 already caught.
 */
function searchScore(row: PatientSearchRow, q: string, phoneDigits: string): number {
  const emr = row.emrId.toLowerCase();
  const name = `${row.firstName} ${row.lastName}`.toLowerCase();
  if (emr === q) return 100;
  if (emr.endsWith(q)) return 80;
  if (phoneDigits.length >= PHONE_QUERY_MIN_LENGTH && row.phone !== null) {
    if (phoneQuery(row.phone).endsWith(phoneDigits)) return 70;
  }
  if (name.startsWith(q)) return 60;
  if (name.includes(q)) return 50;
  const tokens = name.split(/\s+/);
  return tokens.some((token) => token.startsWith(q)) ? 40 : 0;
}

function toSearchHit(row: PatientSearchRow, now: Date): PatientSearchHitWire {
  return {
    emrId: row.emrId,
    name: `${row.firstName} ${row.lastName}`,
    sex: row.sex as PatientSearchHitWire["sex"],
    age: ageOn(row.dateOfBirth, now),
    phone: row.phone,
    billingProfile: row.billingProfile as PatientSearchHitWire["billingProfile"],
    outstandingBalance: toMoney(row.outstandingBalance),
  };
}

/**
 * `GET /api/v1/patients/search?q=` — ranked hits, capped at 8 (§7.4). The
 * candidate read narrows to rows that contain the query; the ladder then scores
 * and orders them deterministically (score, then name, then EMR id), so the
 * same `q` always answers the same ranked list.
 */
export function searchPatients(query: PatientSearchQuery): Promise<PatientSearchHitWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const now = new Date();
      const q = query.q.toLowerCase();
      const digits = phoneQuery(query.q);
      const rows = await searchCandidates(tx, facilityId, query.q);
      return rows
        .map((row) => ({ row, score: searchScore(row, q, digits) }))
        .filter((entry) => entry.score > 0)
        .sort(
          (a, b) =>
            b.score - a.score ||
            `${a.row.firstName} ${a.row.lastName}`.localeCompare(
              `${b.row.firstName} ${b.row.lastName}`,
            ) ||
            a.row.emrId.localeCompare(b.row.emrId),
        )
        .slice(0, SEARCH_LIMIT)
        .map((entry) => toSearchHit(entry.row, now));
    },
    { facilityId },
  );
}

/* ----------------------------------------------------------- patient creation */

import crypto from "node:crypto";
import { ID_SERIES } from "../../config/constants.js";
import { formatBusinessId } from "../../shared/ids.js";
import { nextBusinessId, withTenantTransaction } from "../../platform/db/transaction.js";
import {
  createAllergenRow,
  createPatientReferralRow,
  createPatientRow,
  createVitalReadingRow,
  deletePatientRow,
  recordPatientPaymentRow,
  updatePatientRow,
} from "./repository.js";
import type {
  AddAllergenInput,
  CollectVitalsInput,
  CreatePatientInput,
  CreateReferralInput,
  PatientPaymentInput,
  UpdatePatientInput,
} from "./schemas.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { ewsFrom } from "../nursing/domain/ews.js";
import type { Prisma } from "@prisma/client";

function auditMeta(): { requestId?: string } {
  const reqId = currentContext()?.requestId;
  return reqId ? { requestId: reqId } : {};
}

/** `POST /api/v1/patients` — registers a new patient with auto-generated EMR ID. */
export function createPatient(input: CreatePatientInput): Promise<PatientWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const now = new Date();
      const seq = await nextBusinessId(tx, ID_SERIES.PATIENT.key, ID_SERIES.PATIENT.period, now);
      const emrId = formatBusinessId(ID_SERIES.PATIENT, now, seq);
      const dob = new Date(`${input.dateOfBirth}T00:00:00.000Z`);

      const row = await createPatientRow(
        tx,
        {
          facilityId,
          emrId,
          firstName: input.firstName,
          lastName: input.lastName,
          middleName: input.middleName ?? null,
          dateOfBirth: dob,
          sex: input.sex,
          phone: input.phone ?? null,
          email: input.email === "" ? null : (input.email ?? null),
          bloodGroup: input.bloodGroup ?? null,
          address: input.address ?? null,
          city: input.city ?? null,
          state: input.state ?? null,
          country: input.country ?? "NG",
          billingProfile: input.billingProfile,
          insurerName: input.insurer ?? null,
          policyNumber: input.policyNumber ?? null,
          creditLimit: input.creditLimit,
          notes: input.notes ?? null,
        },
        now,
      );

      // Check for core assigned registration fee and raise a BillLine if configured
      try {
        const facility = await tx.facility.findUnique({
          where: { id: facilityId },
          select: { settings: true },
        });
        const settings = (facility?.settings && typeof facility.settings === "object" ? facility.settings : {}) as Record<string, unknown>;
        const feeAssignments = (settings.feeAssignments && typeof settings.feeAssignments === "object" ? settings.feeAssignments : {}) as Record<string, unknown>;
        const regFeeId = typeof feeAssignments.registrationFee === "string" ? feeAssignments.registrationFee : null;
        if (regFeeId) {
          const feeItem = await tx.feeItem.findFirst({
            where: { facilityId, id: regFeeId, active: true },
          });
          if (feeItem) {
            const feePrice = typeof feeItem.unitPrice === "number" ? feeItem.unitPrice : Number(feeItem.unitPrice);
            await tx.billLine.create({
              data: {
                id: crypto.randomUUID(),
                facilityId,
                patientId: row.id,
                category: feeItem.category,
                serviceCentre: feeItem.groupName || "Health Information Management (HIM)",
                description: `Patient Registration Fee: ${feeItem.name}`,
                quantity: 1,
                unitPrice: feePrice,
                discount: 0,
                amount: feePrice,
                orderedAt: now,
                billed: false,
                sourceType: "PatientRegistration",
                sourceId: row.id,
              },
            });
          }
        }
      } catch (err) {
        console.warn("Failed to automatically raise registration fee bill line:", err);
      }

      return toPatientWire(row);
    },
    { facilityId },
  );
}

/** `PATCH /api/v1/patients/*emrId` — updates patient details. */
export function updatePatient(emrId: string, input: UpdatePatientInput): Promise<PatientWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const existing = await findByEmrId(tx, facilityId, emrId, new Date());
      if (!existing || existing.deletedAt !== null) {
        throw new NotFoundError("Patient", emrId);
      }
      const now = new Date();
      const patch: Prisma.PatientUpdateInput = {};
      if (input.firstName !== undefined) patch.firstName = input.firstName;
      if (input.lastName !== undefined) patch.lastName = input.lastName;
      if (input.middleName !== undefined) patch.middleName = input.middleName;
      if (input.dateOfBirth !== undefined) patch.dateOfBirth = new Date(`${input.dateOfBirth}T00:00:00.000Z`);
      if (input.sex !== undefined) patch.sex = input.sex;
      if (input.phone !== undefined) patch.phone = input.phone;
      if (input.email !== undefined) patch.email = input.email === "" ? null : input.email;
      if (input.bloodGroup !== undefined) patch.bloodGroup = input.bloodGroup;
      if (input.address !== undefined) patch.address = input.address;
      if (input.city !== undefined) patch.city = input.city;
      if (input.state !== undefined) patch.state = input.state;
      if (input.country !== undefined) patch.country = input.country;
      if (input.billingProfile !== undefined) patch.billingProfile = input.billingProfile;
      if (input.insurer !== undefined) patch.insurerName = input.insurer;
      if (input.policyNumber !== undefined) patch.policyNumber = input.policyNumber;
      if (input.creditLimit !== undefined) patch.creditLimit = input.creditLimit;
      if (input.notes !== undefined) patch.notes = input.notes;

      const updated = await updatePatientRow(tx, facilityId, emrId, patch, now);
      if (!updated) throw new NotFoundError("Patient", emrId);

      await writeAudit(
        tx,
        {
          action: "patient.updated",
          entityType: "patient",
          entityId: updated.id,
          businessId: emrId,
          after: { emrId, ...input },
        },
        auditMeta(),
      );

      return toPatientWire(updated);
    },
    { facilityId },
  );
}

/** `DELETE /api/v1/patients/*emrId` — soft-deletes a patient record. */
export function deletePatient(emrId: string): Promise<void> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const existing = await findByEmrId(tx, facilityId, emrId, new Date());
      if (!existing || existing.deletedAt !== null) {
        throw new NotFoundError("Patient", emrId);
      }
      const now = new Date();
      await deletePatientRow(tx, facilityId, emrId, now);

      await writeAudit(
        tx,
        {
          action: "patient.updated",
          entityType: "patient",
          entityId: existing.id,
          businessId: emrId,
          after: { deletedAt: now.toISOString() },
        },
        auditMeta(),
      );
    },
    { facilityId },
  );
}

/** `POST /api/v1/patients/vitals` — records vital signs for a patient. */
export function collectVitals(input: CollectVitalsInput): Promise<any> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findByEmrId(tx, facilityId, input.emrId, new Date());
      if (!patient || patient.deletedAt !== null) {
        throw new NotFoundError("Patient", input.emrId);
      }
      const ctx = currentContext();
      const now = new Date();

      const result = await createVitalReadingRow(
        tx,
        facilityId,
        patient.id,
        input,
        { userId: ctx?.actor?.userId, displayName: ctx?.actor?.displayName ?? "Staff" },
        now,
      );

      let ews = null;
      if (
        input.respiratoryRate != null &&
        input.spo2 != null &&
        input.temperature != null &&
        input.systolicBp != null &&
        input.pulse != null &&
        input.avpu != null
      ) {
        const avpuCode =
          input.avpu === "Alert"
            ? "A"
            : input.avpu === "Voice"
              ? "V"
              : input.avpu === "Pain"
                ? "P"
                : "U";
        const ewsVitals: {
          respiratoryRate: number;
          oxygenSaturation: number;
          temperature: number;
          systolic: number;
          pulse: number;
          avpu: "A" | "V" | "P" | "U";
          diastolic?: number;
        } = {
          respiratoryRate: input.respiratoryRate,
          oxygenSaturation: input.spo2,
          temperature: input.temperature,
          systolic: input.systolicBp,
          pulse: input.pulse,
          avpu: avpuCode as "A" | "V" | "P" | "U",
        };
        if (input.diastolicBp != null) {
          ewsVitals.diastolic = input.diastolicBp;
        }
        ews = ewsFrom(ewsVitals);
      }

      await writeAudit(
        tx,
        {
          action: "nursing.vitals_recorded",
          entityType: "vital_reading",
          entityId: result.id,
          businessId: input.emrId,
          after: { ...input, ewsScore: ews?.score },
        },
        auditMeta(),
      );

      return {
        ...result,
        patientEmrId: input.emrId,
        ews,
      };
    },
    { facilityId },
  );
}

/** `POST /api/v1/patients/allergens` — adds a recorded allergy for a patient. */
export function addAllergen(input: AddAllergenInput): Promise<AllergenWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findByEmrId(tx, facilityId, input.emrId, new Date());
      if (!patient || patient.deletedAt !== null) {
        throw new NotFoundError("Patient", input.emrId);
      }
      const now = new Date();
      const row = await createAllergenRow(
        tx,
        facilityId,
        patient.id,
        {
          category: input.category,
          allergen: input.allergen,
          reaction: input.reaction,
          severity: input.severity,
        },
        now,
      );

      await writeAudit(
        tx,
        {
          action: "patient.updated",
          entityType: "allergen",
          entityId: row.id,
          businessId: input.emrId,
          after: input,
        },
        auditMeta(),
      );

      return toAllergenWire(row);
    },
    { facilityId },
  );
}

/** `POST /api/v1/patients/payments` — records payment towards outstanding balance. */
export function recordPatientPayment(input: PatientPaymentInput): Promise<{
  paymentId: string;
  reference: string;
  outstandingBalance: number;
}> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findByEmrId(tx, facilityId, input.emrId, new Date());
      if (!patient || patient.deletedAt !== null) {
        throw new NotFoundError("Patient", input.emrId);
      }
      const ctx = currentContext();
      const now = new Date();

      const result = await recordPatientPaymentRow(
        tx,
        facilityId,
        patient,
        input,
        { userId: ctx?.actor?.userId },
        now,
      );

      await writeAudit(
        tx,
        {
          action: "billing.payment_recorded",
          entityType: "payment",
          entityId: result.paymentId,
          businessId: result.reference,
          after: {
            patientEmrId: input.emrId,
            amount: input.amount,
            method: input.method,
            outstandingBalance: result.newBalance,
          },
        },
        auditMeta(),
      );

      return {
        paymentId: result.paymentId,
        reference: result.reference,
        outstandingBalance: result.newBalance,
      };
    },
    { facilityId },
  );
}

/** `POST /api/v1/patients/referrals` — records a referral for a patient. */
export function createReferral(input: CreateReferralInput): Promise<{
  id: string;
  referralReason: string;
  createdAt: string;
}> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findByEmrId(tx, facilityId, input.emrId, new Date());
      if (!patient || patient.deletedAt !== null) {
        throw new NotFoundError("Patient", input.emrId);
      }
      const ctx = currentContext();
      const now = new Date();

      const result = await createPatientReferralRow(
        tx,
        facilityId,
        patient.id,
        input,
        { displayName: ctx?.actor?.displayName ?? "Staff" },
        now,
      );

      await writeAudit(
        tx,
        {
          action: "patient.updated",
          entityType: "referral",
          entityId: result.id,
          businessId: input.emrId,
          after: input,
        },
        auditMeta(),
      );

      return {
        id: result.id,
        referralReason: result.referralReason,
        createdAt: result.createdAt.toISOString(),
      };
    },
    { facilityId },
  );
}