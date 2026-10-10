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
import { findByEmrId, findPage, type AllergenRow, type MoneyValue, type PatientRow } from "./repository.js";
import type { AllergenWire, PatientListQuery, PatientWire } from "./schemas.js";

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