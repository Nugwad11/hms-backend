/**
 * Antenatal — repository.
 *
 * The service layer owns the transaction (`withReadTransaction`); this file
 * owns the query shapes. One read serves §1.2's antenatal list:
 *
 *   - `findAntenatalEnrollments` — newest booking first (`bookedAt DESC,
 *     id DESC`), the mock's `antenatalEnrollments` export order. `id DESC`
 *     breaks the (theoretical) tie between two enrollments booked at the same
 *     instant so the order is total.
 *
 * Every read carries `facilityId` explicitly and resolves one relation in its
 * `include`: `patient` (the §1.2 `patientEmrId` / `patientName` embed). No
 * `select` on the enrollment: the fake resolves includes structurally, and
 * these rows are read once per request into a shaped interface anyway.
 *
 * `obstetricianId` has a Prisma relation but no contract home — the wire
 * renders the denormalised `obstetricianName` column, not the `User` — so it
 * is never selected.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "../../platform/db/prisma.js";

/** The patient fields the antenatal list embeds (`emrId` + display name). */
interface EmbeddedPatient {
  emrId: string;
  firstName: string;
  lastName: string;
}

/** An `antenatal_enrollments` row as the wire reads it, patient embedded. */
export interface AntenatalEnrollmentRow {
  /** The row UUID — the contract has no `id`, so the wire never sees it. */
  id: string;
  bookedAt: Date;
  /** "Routine" | "Complication". */
  reason: string;
  complicationNote: string | null;
  /** Denormalised display name the wire renders as `obstetrician`. */
  obstetricianName: string;
  /** `@db.Date` — a date, not a timestamp. */
  lmp: Date | null;
  /** "Patient" | "Scan" | "Unknown". */
  lmpSource: string;
  edd: Date;
  fatherName: string;
  fatherPhone: string;
  fatherBloodGroup: string | null;
  gravida: number | null;
  para: number | null;
  miscarriages: number | null;
  packagePlan: string | null;
  patient: EmbeddedPatient;
}

const antenatalEnrollmentInclude = {
  patient: { select: { emrId: true, firstName: true, lastName: true } },
} satisfies Prisma.AntenatalEnrollmentInclude;

/**
 * The enrollment list, newest booking first. `id DESC` breaks an instant tie so
 * two rows can never swap places between reads.
 */
export function findAntenatalEnrollments(
  tx: Tx,
  where: Prisma.AntenatalEnrollmentWhereInput,
): Promise<AntenatalEnrollmentRow[]> {
  return tx.antenatalEnrollment.findMany({
    where,
    orderBy: [{ bookedAt: "desc" }, { id: "desc" }],
    include: antenatalEnrollmentInclude,
  });
}

export function findPatientByEmrOrId(
  tx: Tx,
  facilityId: string,
  patient: string,
): Promise<{ id: string; emrId: string; firstName: string; lastName: string } | null> {
  const isEmr = /^EMR\/\d{2}\/\d{2}\/\d{4}$/.test(patient);
  return tx.patient.findFirst({
    where: isEmr
      ? { facilityId, emrId: patient, deletedAt: null }
      : { facilityId, id: patient, deletedAt: null },
    select: { id: true, emrId: true, firstName: true, lastName: true },
  });
}

export function upsertAntenatalEnrollmentRow(
  tx: Tx,
  data: Prisma.AntenatalEnrollmentUncheckedCreateInput,
): Promise<AntenatalEnrollmentRow> {
  return tx.antenatalEnrollment.upsert({
    where: { patientId: data.patientId },
    create: data,
    update: data,
    include: antenatalEnrollmentInclude,
  });
}