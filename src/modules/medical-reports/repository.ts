/**
 * Medical reports — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's medical-reports list:
 *
 *   - `findMedicalReports` — newest request first (`requestedAt DESC,
 *     id DESC`). The mock exports this block in no particular order (it is a
 *     flat literal, unlike the sorted clinical lists), so newest-first is the
 *     page's natural reading and `id DESC` makes the order total. Recorded as
 *     a divergence in `BUILD_STATUS.md`.
 *
 * One `include` resolves every relation the wire embeds, so the list is one
 * query, not N+1:
 *
 *   - `patient` → the §1.2 `patientEmrId` / `patientName` embed;
 *   - `referralCompany` → the contract's `referralCompany` **name** (nullable,
 *     unlike appointments, which always embeds one);
 *   - `notes` → the child array, oldest-first (the order they were added),
 *     narrowed to the three wire fields.
 *
 * `clinic`, `requestedBy`, `approvedBy` and `billLine` have relations but no
 * contract home — the wire renders neither the clinic, the requesting user,
 * the approver nor the bill line — so they are never selected.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields the medical-reports list embeds. */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** A `medical_report_notes` row as the nested `include` returns it. */
export interface MedicalReportNoteRow {
  id: string;
  body: string;
  at: Date;
}

/** A `medical_reports` row as the wire reads it, relations resolved. */
export interface MedicalReportRow {
  /** The row UUID — the wire never sees it (its `id` is `reportId`). */
  id: string;
  reportId: string;
  businessCentre: string;
  medicalExam: string;
  requestNote: string | null;
  referredBy: string | null;
  /** "Open" | "Approved" | "Cancelled". */
  state: string;
  requestedAt: Date;
  patient: EmbeddedPatient;
  notes: MedicalReportNoteRow[];
  referralCompany: { name: string } | null;
}

const medicalReportInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
  referralCompany: { select: { name: true } },
  // Notes accrue chronologically; `id ASC` breaks an instant tie so two notes
  // entered together keep a stable order.
  notes: {
    select: { id: true, body: true, at: true },
    orderBy: [{ at: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.MedicalReportInclude;

/**
 * The report list, newest request first. `id DESC` breaks an instant tie so two
 * rows can never swap places between reads.
 */
export function findMedicalReports(
  tx: Tx,
  where: Prisma.MedicalReportWhereInput,
): Promise<MedicalReportRow[]> {
  return tx.medicalReport.findMany({
    where,
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    include: medicalReportInclude,
  });
}

export function findPatientByEmrOrId(
  tx: Tx,
  facilityId: string,
  patient: string,
): Promise<{ id: string } | null> {
  const isEmr = /^EMR\/\d{2}\/\d{2}\/\d{4}$/.test(patient);
  return tx.patient.findFirst({
    where: isEmr
      ? { facilityId, emrId: patient, deletedAt: null }
      : { facilityId, id: patient, deletedAt: null },
    select: { id: true },
  });
}

export function createMedicalReportRow(
  tx: Tx,
  data: Prisma.MedicalReportUncheckedCreateInput,
): Promise<MedicalReportRow> {
  return tx.medicalReport.create({ data, include: medicalReportInclude });
}