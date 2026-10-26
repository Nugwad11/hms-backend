/**
 * Medical reports — service.
 *
 * §1.2's medical-reports read surface, one plain `{ data }` list (the page
 * filters its tabs client-side):
 *
 *   GET /medical-reports → reports newest-request first, `?patient=`
 *
 * ## Wire `id` is the business id
 *
 * `medical_reports.reportId` (`MR/YY/MM/NNNN`) is the identity the frontend
 * knows; the row UUID has no wire home — same rule as appointments' `APT/…`
 * and laboratory's `LAB/…`.
 *
 * ## `referralCompany` is a resolved name, `referredBy` is free text
 *
 * The relation's `name` and the free-text `referredBy` column are two
 * different things and never substituted for one another. A report that names
 * a company but no `referredBy` (or vice versa) renders exactly what it holds.
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * `requestNote`, `referredBy`, `referralCompany` and `notes` drop out when
 * their column/relation is absent, and an empty note array is omitted rather
 * than sent as `[]` — `?:` in `lib/types.ts` means absent.
 */
import { ID_SERIES } from "../../config/constants.js";
import { requireActor, requireFacilityId } from "../../platform/db/request-context.js";
import { nextBusinessId, withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import { NotFoundError } from "../../platform/errors/index.js";
import {
  createMedicalReportRow,
  findMedicalReports,
  findPatientByEmrOrId,
  type MedicalReportRow,
} from "./repository.js";
import type { CreateMedicalReportInput, MedicalReportWire, MedicalReportsQuery } from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union
 * at the boundary has already proven the value is one of the two; the EMR
 * pattern decides which predicate builds, and the EMR branch requires a live
 * patient — a deleted patient's reports must not be discoverable.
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

function toMedicalReportWire(row: MedicalReportRow): MedicalReportWire {
  const notes = row.notes.map((note) => ({
    id: note.id,
    body: note.body,
    at: note.at.toISOString(),
  }));
  return {
    id: row.reportId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    businessCentre: row.businessCentre,
    medicalExam: row.medicalExam,
    ...(row.requestNote === null ? {} : { requestNote: row.requestNote }),
    ...(row.referredBy === null ? {} : { referredBy: row.referredBy }),
    ...(row.referralCompany === null ? {} : { referralCompany: row.referralCompany.name }),
    state: row.state as MedicalReportWire["state"],
    ...(notes.length === 0 ? {} : { notes }),
    requestedAt: row.requestedAt.toISOString(),
  };
}

/** `GET /api/v1/medical-reports` — the report list, newest request first. */
export function listMedicalReports(query: MedicalReportsQuery): Promise<MedicalReportWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findMedicalReports(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      return rows.map(toMedicalReportWire);
    },
    { facilityId },
  );
}

export function createMedicalReport(input: CreateMedicalReportInput): Promise<MedicalReportWire> {
  const actor = requireActor();
  const facilityId = actor.facilityId;
  return withTenantTransaction(
    async (tx) => {
    const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
    if (!patient) throw new NotFoundError("Patient", input.patient);

    const now = new Date();
    const sequence = await nextBusinessId(
      tx,
      ID_SERIES.MEDICAL_REPORT.key,
      ID_SERIES.MEDICAL_REPORT.period,
      now,
    );
    const reportId = formatBusinessId(ID_SERIES.MEDICAL_REPORT, now, sequence);
    const row = await createMedicalReportRow(tx, {
      id: newId(),
      facilityId,
      reportId,
      patientId: patient.id,
      requestedById: actor.userId,
      businessCentre: input.businessCentre,
      medicalExam: input.medicalExam,
      requestNote: input.requestNote || null,
      referredBy: input.referredBy || null,
      state: "Open",
      requestedAt: now,
    });

    await writeAudit(tx, {
      action: "medical_report.request_created",
      entityType: "medical_report",
      entityId: row.id,
      businessId: reportId,
      after: {
        patientId: patient.id,
        businessCentre: input.businessCentre,
        medicalExam: input.medicalExam,
        state: "Open",
      },
    });

    return toMedicalReportWire(row);
    },
    { facilityId },
  );
}