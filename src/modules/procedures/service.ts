/**
 * Procedures — service.
 *
 * §1.2's procedure read surface, one plain `{ data }` list (the procedure page
 * renders its worklist whole and filters its status pills client-side):
 *
 *   GET /procedures → requests ordered Started → Open → closed, `?patient=`
 *
 * ## Wire `id` is the business id
 *
 * `procedure_requests.procedureId` (`RQYY/MM/NNNN` — no slash after the
 * prefix, no day component, §1.6) is the identity the frontend knows; the row
 * UUID has no wire home — the same rule as labs' `LAB/…`, imaging's `SC…` and
 * pharmacy's `RX/…`.
 *
 * ## Ordering mirrors the procedure page
 *
 * The repository returns `requestedAt DESC, id DESC`; the page then sorts
 * Started first, then Open, then everything else, most-recent first within each
 * group. `Array.prototype.sort` is stable, so a stable sort by status rank
 * keeps each rank group in the repository's most-recent-first order — the
 * encounters module's exact pattern, copied so the API order and the page
 * order cannot drift.
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * `category`, `primaryDiagnosis`, `requestNote`, `referredBy`, `resources`,
 * `consumables`, `medicationsUsed`, `notes` and `attachments` drop out when
 * their column is null (or their relation is empty) — `?:` in `lib/types.ts`
 * means absent. `equipment` has no schema home and is never emitted (see
 * `schemas.ts`).
 *
 * The nested lists render whatever the request stores, regardless of `status`:
 * the contract records that a procedure's sub-features "only become active once
 * a request is Started", but that is a UI activation rule, and the read surface
 * must not hide a row that exists. The procedure page applies the activation
 * gate when it renders the started-request detail section.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import {
  findProcedureRequests,
  type ProcedureConsumableRow,
  type ProcedureMedicationRow,
  type ProcedureNoteRow,
  type ProcedureRequestRow,
  type ProcedureResourceRow,
} from "./repository.js";
import type {
  ProcedureConsumableWire,
  ProcedureNoteTypeWire,
  ProcedureNoteWire,
  ProcedureRequestWire,
  ProceduresQuery,
  ProcedureResourceWire,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * 0 for Started, 1 for Open, 2 for Concluded/Cancelled — the procedure page's
 * `rank`, copied so the API's order and the page's order cannot drift.
 */
function statusRank(status: string): number {
  return status === "Started" ? 0 : status === "Open" ? 1 : 2;
}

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

function toResourceWire(row: ProcedureResourceRow): ProcedureResourceWire {
  return { role: row.role, staff: row.staffName };
}

function toConsumableWire(row: ProcedureConsumableRow): ProcedureConsumableWire {
  return { name: row.item, quantity: row.quantity };
}

/**
 * `procedure_medications` keeps `drug` / `dose` / `route` in separate columns,
 * but the contract types `medicationsUsed` as display strings, so the parts are
 * joined with single spaces — reproducing the mock's `"Cefuroxime 1.5 g IV"`.
 */
function toMedicationString(row: ProcedureMedicationRow): string {
  return [row.drug, row.dose, row.route].filter(Boolean).join(" ");
}

function toNoteWire(row: ProcedureNoteRow): ProcedureNoteWire {
  return {
    id: row.id,
    specialty: row.specialty,
    type: row.noteType as ProcedureNoteTypeWire,
    body: row.body,
    at: row.at.toISOString(),
  };
}

function toProcedureRequestWire(row: ProcedureRequestRow): ProcedureRequestWire {
  const resources = row.resources.map(toResourceWire);
  const consumables = row.consumables.map(toConsumableWire);
  const medicationsUsed = row.medications.map(toMedicationString);
  const notes = row.notes.map(toNoteWire);
  const attachments = row.attachments.map((attachment) => attachment.fileName);
  return {
    id: row.procedureId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    location: row.location,
    businessUnit: row.businessUnit,
    ...(row.category === null ? {} : { category: row.category }),
    procedureName: row.procedureName,
    ...(row.primaryDiagnosis === null ? {} : { primaryDiagnosis: row.primaryDiagnosis }),
    ...(row.requestNote === null ? {} : { requestNote: row.requestNote }),
    ...(row.referredBy === null ? {} : { referredBy: row.referredBy }),
    status: row.status as ProcedureRequestWire["status"],
    billing: row.billing as ProcedureRequestWire["billing"],
    orderedVia: row.orderedVia as ProcedureRequestWire["orderedVia"],
    requestedAt: row.requestedAt.toISOString(),
    ...(resources.length === 0 ? {} : { resources }),
    ...(consumables.length === 0 ? {} : { consumables }),
    ...(medicationsUsed.length === 0 ? {} : { medicationsUsed }),
    ...(notes.length === 0 ? {} : { notes }),
    ...(attachments.length === 0 ? {} : { attachments }),
  };
}

/** `GET /api/v1/procedures` — the procedure list, Started first then newest. */
export function listProcedureRequests(query: ProceduresQuery): Promise<ProcedureRequestWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findProcedureRequests(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      // Stable sort: `requestedAt DESC` from the repository is preserved within
      // each status-rank group, so the order is the page's exact order.
      return rows
        .map(toProcedureRequestWire)
        .sort((a, b) => statusRank(a.status) - statusRank(b.status));
    },
    { facilityId },
  );
}