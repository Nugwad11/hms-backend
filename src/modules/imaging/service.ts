/**
 * Imaging — service.
 *
 * §1.2's imaging read surface, one plain `{ data }` list (the imaging page
 * renders its worklist whole and filters its tabs client-side):
 *
 *   GET /imaging-requests → requests newest-first, `?patient=`
 *
 * ## Wire `id` is the business id
 *
 * `imaging_requests.imagingRequestId` (`SCYY/MM/DD/NNNN`, the date-embedded
 * §1.6 pattern) is the identity the frontend knows; the row UUID has no wire
 * home — the same rule as labs' `LAB/…`, appointments' `APT/…` and
 * admissions' `ADM/…`.
 *
 * ## `attachments` are filenames, not storage rows
 *
 * §1.5 gap 16 turned the contract's `string[]` into real storage metadata;
 * the wire keeps the contract's shape and ships each live attachment's
 * `fileName` in upload order. Soft-deleted attachments (`deletedAt`) never
 * surface — the include already filters them, so this mapper only reads what
 * the repository hands it.
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * `capturedAt`, `reportNotes`, `attachments`, `approvedAt` and
 * `rejectedReason` drop out when their column is null — `?:` in
 * `lib/types.ts` means absent.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { nextBusinessId, withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import { ID_SERIES } from "../../config/constants.js";
import { NotFoundError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { currentContext } from "../../http/middleware/request-context.js";
import {
  createImagingRequestRow,
  findImagingRequests,
  findPatientByEmrOrId,
  type ImagingRequestRow,
} from "./repository.js";
import type {
  CreateImagingRequestInput,
  ImagingRequestWire,
  ImagingRequestsQuery,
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

function toImagingRequestWire(row: ImagingRequestRow): ImagingRequestWire {
  const attachments = row.attachments.map((attachment) => attachment.fileName);
  return {
    id: row.imagingRequestId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    investigation: row.investigation,
    businessUnit: row.businessUnit,
    orderedVia: row.orderedVia as ImagingRequestWire["orderedVia"],
    requestedAt: row.requestedAt.toISOString(),
    // The registry's vocabulary, passed through verbatim — the lowercase r in
    // "Open request" is the contract's, and the page renders it as-is.
    state: row.state as ImagingRequestWire["state"],
    ...(row.capturedAt === null ? {} : { capturedAt: row.capturedAt.toISOString() }),
    ...(row.reportNotes === null ? {} : { reportNotes: row.reportNotes }),
    ...(attachments.length === 0 ? {} : { attachments }),
    ...(row.approvedAt === null ? {} : { approvedAt: row.approvedAt.toISOString() }),
    ...(row.rejectedReason === null ? {} : { rejectedReason: row.rejectedReason }),
  };
}

/** `GET /api/v1/imaging-requests` — the imaging worklist, newest first. */
export function listImagingRequests(query: ImagingRequestsQuery): Promise<ImagingRequestWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findImagingRequests(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      return rows.map(toImagingRequestWire);
    },
    { facilityId },
  );
}

export function createImagingRequest(input: CreateImagingRequestInput): Promise<ImagingRequestWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
      if (!patient) throw new NotFoundError("Patient", input.patient);
      const ctx = currentContext();
      const now = new Date();
      const seq = await nextBusinessId(tx, ID_SERIES.IMAGING_REQUEST.key, ID_SERIES.IMAGING_REQUEST.period, now);
      const imagingRequestId = formatBusinessId(ID_SERIES.IMAGING_REQUEST, now, seq);

      const row = await createImagingRequestRow(tx, {
        id: newId(),
        facilityId,
        imagingRequestId,
        patientId: patient.id,
        investigation: input.investigation,
        businessUnit: input.businessUnit,
        orderedVia: input.orderedVia,
        clinicalNotes: input.clinicalNotes ?? null,
        state: "Open request",
        requestedAt: now,
        requestedById: ctx?.actor?.userId ?? null,
      });

      await writeAudit(tx, {
        action: "imaging.request_created",
        entityType: "imaging_request",
        entityId: row.id,
        businessId: imagingRequestId,
        after: { ...input },
      });

      return toImagingRequestWire(row);
    },
    { facilityId },
  );
}
