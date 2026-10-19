/**
 * Laboratory — service.
 *
 * §1.2's lab read surface, one plain `{ data }` list (the lab page renders
 * its worklist whole and filters its tabs client-side):
 *
 *   GET /lab-requests → requests newest-first, `?patient=`
 *
 * ## Wire `id` is the business id
 *
 * `lab_requests.labRequestId` (`LAB/YY/MM/NNNN`) is the identity the frontend
 * knows; the row UUID has no wire home — same rule as appointments' `APT/…`
 * and admissions' `ADM/…`.
 *
 * ## `specimen.takenBy` is one batched read, not one per row
 *
 * `specimenTakenById` has no Prisma relation, so the display name is composed
 * from the `users` row (`title + firstName + lastName`, as appointments and
 * encounters compose theirs) through a single `id IN (…)` per request. A
 * dangling id keeps the bundle and reports the raw id — the collection
 * happened, and hiding its timestamp to avoid an unresolvable name would
 * misreport the workflow (recorded divergence in `BUILD_STATUS.md`). A
 * collection with no taker id at all drops the bundle: `takenBy` is a
 * required member of the contract's object.
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * `panel`, `specimen`, `receivedAt`, `result`, `approvedAt` and
 * `rejectedReason` drop out when their column is null — `?:` in
 * `lib/types.ts` means absent.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { nextBusinessId, withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import type { Tx } from "../../platform/db/prisma.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import { ID_SERIES } from "../../config/constants.js";
import { NotFoundError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { currentContext } from "../../http/middleware/request-context.js";
import {
  createLabRequestRow,
  findLabRequests,
  findPatientByEmrOrId,
  findSpecimenTakers,
  type LabRequestRow,
  type LabResultRow,
  type SpecimenTakerRow,
} from "./repository.js";
import type {
  CreateLabRequestInput,
  LabRequestWire,
  LabRequestsQuery,
  LabResultFlagWire,
  LabResultWire,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union
 * at the boundary has already proven the value is one of the two; the EMR
 * pattern decides which predicate builds, and the EMR branch requires a live
 * patient — a deleted patient's requests must not be discoverable.
 */
function patientScope(patient: string | undefined): {
  patient?: { emrId: string; deletedAt: null };
  patientId?: string;
} {
  if (patient === undefined) return {};
  return PATIENT_EMR_ID.test(patient)
    ? { patient: { emrId: patient, deletedAt: null } }
    : { patientId: patient };
}

/**
 * Numeric analytes keep a numeric column so reference-range comparison is
 * arithmetic, not string parsing; textual results store only `valueText`.
 * The wire field is a string either way — `"11.4"`, `"Negative"` — and a row
 * with neither column reports `""` rather than `null`.
 */
function toResultWire(row: LabResultRow): LabResultWire {
  return {
    test: row.test,
    value: row.valueText ?? (row.valueNumeric === null ? "" : String(row.valueNumeric)),
    unit: row.unit ?? "",
    referenceRange: row.referenceRange ?? "",
    ...(row.flag === null ? {} : { flag: row.flag as LabResultFlagWire }),
  };
}

/** Mock clinician strings ("Lab. Tech. A. Ojo") are composed names. */
function toStaffName(row: SpecimenTakerRow): string {
  return [row.title, row.firstName, row.lastName].filter(Boolean).join(" ");
}

/**
 * One batched `IN` lookup for every taker referenced by these rows,
 * returning `id → display name`. Ids are de-duplicated; an id that no longer
 * resolves has no entry and the mapper falls back to the raw id.
 */
async function specimenTakerIndex(tx: Tx, rows: LabRequestRow[]): Promise<Map<string, string>> {
  const ids = [
    ...new Set(rows.map((row) => row.specimenTakenById).filter((id): id is string => id !== null)),
  ];
  const takers = await findSpecimenTakers(tx, ids);
  return new Map(takers.map((row) => [row.id, toStaffName(row)]));
}

/**
 * The contract's specimen bundle: present exactly when a collection was
 * recorded **and** attributed (see the file header). A dangling taker id
 * keeps the timestamp and reports the id; a missing id drops the bundle.
 */
function specimenWire(
  row: LabRequestRow,
  takers: Map<string, string>,
): { takenAt: string; takenBy: string } | undefined {
  if (row.specimenTakenAt === null || row.specimenTakenById === null) return undefined;
  const takenBy = takers.get(row.specimenTakenById) ?? row.specimenTakenById;
  return { takenAt: row.specimenTakenAt.toISOString(), takenBy };
}

function toLabRequestWire(row: LabRequestRow, takers: Map<string, string>): LabRequestWire {
  const specimen = specimenWire(row, takers);
  const results = row.results.map(toResultWire);
  return {
    id: row.labRequestId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    testName: row.testName,
    ...(row.panelName === null ? {} : { panel: row.panelName }),
    businessUnit: row.businessUnit,
    orderedVia: row.orderedVia as LabRequestWire["orderedVia"],
    requestedAt: row.requestedAt.toISOString(),
    // The registry's vocabulary, passed through verbatim — the capital R in
    // "Open Request" is the contract's, and the page renders it as-is.
    state: row.state as LabRequestWire["state"],
    priority: row.priority as LabRequestWire["priority"],
    ...(specimen === undefined ? {} : { specimen }),
    ...(row.specimenReceivedAt === null ? {} : { receivedAt: row.specimenReceivedAt.toISOString() }),
    ...(results.length === 0 ? {} : { result: results }),
    ...(row.approvedAt === null ? {} : { approvedAt: row.approvedAt.toISOString() }),
    ...(row.rejectedReason === null ? {} : { rejectedReason: row.rejectedReason }),
  };
}

/** `GET /api/v1/lab-requests` — the lab worklist, newest first. */
export function listLabRequests(query: LabRequestsQuery): Promise<LabRequestWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findLabRequests(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      const takers = await specimenTakerIndex(tx, rows);
      return rows.map((row) => toLabRequestWire(row, takers));
    },
    { facilityId },
  );
}

export function createLabRequest(input: CreateLabRequestInput): Promise<LabRequestWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
      if (!patient) throw new NotFoundError("Patient", input.patient);
      const ctx = currentContext();
      const now = new Date();
      const seq = await nextBusinessId(tx, ID_SERIES.LAB_REQUEST.key, ID_SERIES.LAB_REQUEST.period, now);
      const labRequestId = formatBusinessId(ID_SERIES.LAB_REQUEST, now, seq);

      const row = await createLabRequestRow(tx, {
        id: newId(),
        facilityId,
        labRequestId,
        patientId: patient.id,
        testName: input.testName,
        panelName: input.panel ?? null,
        businessUnit: input.businessUnit,
        orderedVia: input.orderedVia,
        priority: input.priority,
        state: "Open Request",
        requestedAt: now,
        orderedById: ctx?.actor?.userId ?? null,
      });

      await writeAudit(tx, {
        action: "laboratory.request_created",
        entityType: "lab_request",
        entityId: row.id,
        businessId: labRequestId,
        after: { ...input },
      });

      return toLabRequestWire(row, new Map());
    },
    { facilityId },
  );
}
