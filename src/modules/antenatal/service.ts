/**
 * Antenatal — service.
 *
 * §1.2's antenatal read surface, one plain `{ data }` list (the ANC page
 * filters its worklist client-side):
 *
 *   GET /antenatal → enrollments newest-booking first, `?patient=`
 *
 * ## The contract has no `id`
 *
 * `AntenatalEnrollment` (`hms-frontend/lib/types.ts`) names the patient by EMR
 * id and carries no row identity at all — one active enrollment per patient,
 * so the EMR id is the identity the page uses. The row UUID is never exposed.
 *
 * ## Date-only columns serialise as `YYYY-MM-DD`
 *
 * `lmp` and `edd` are `@db.Date` (§ the model's comment): a calendar date, not
 * an instant. `toDateKey` renders the UTC calendar day so a timestamp at
 * midnight cannot drift a day across zones; the contract's `daysUntil`-style
 * maths parses these strings directly.
 *
 * ## The contract's optional fields are omitted, never `null`
 *
 * `complicationNote`, `lmp`, `fatherBloodGroup`, `gravida`, `para`,
 * `miscarriages` and `packagePlan` drop out when their column is null — `?:`
 * in `lib/types.ts` means absent.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { newId } from "../../shared/ids.js";
import { NotFoundError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { toDateKey } from "../../shared/datetime.js";
import {
  findAntenatalEnrollments,
  findPatientByEmrOrId,
  upsertAntenatalEnrollmentRow,
  type AntenatalEnrollmentRow,
} from "./repository.js";
import type {
  AntenatalEnrollmentWire,
  AntenatalQuery,
  AntenatalVisitWire,
  CreateAntenatalEnrollmentInput,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union
 * at the boundary has already proven one of the two; the EMR pattern decides
 * which predicate builds, and the EMR branch requires a live patient — a
 * deleted patient's enrollment must not be discoverable.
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

const ANC_MILESTONES = [
  {
    week: 12,
    title: "ANC Contact 1 - Booking & 1st Trimester Screen",
    description: "Initial booking review, baseline laboratory screens, ultrasound dating, nutritional guidance",
  },
  {
    week: 20,
    title: "ANC Contact 2 - Mid-Trimester Anomaly Scan",
    description: "Fetal anomaly evaluation, placental localization, maternal blood pressure & urine dipstick",
  },
  {
    week: 26,
    title: "ANC Contact 3 - Gestational Diabetes & Rh Screening",
    description: "OGTT glucose tolerance test, Anti-D prophylaxis review if Rh-negative, fundal height",
  },
  {
    week: 30,
    title: "ANC Contact 4 - 3rd Trimester Growth & Pre-eclampsia Check",
    description: "Fetal growth monitoring, maternal blood pressure & urine protein check",
  },
  {
    week: 34,
    title: "ANC Contact 5 - Fetal Presentation & Tetanus Prophylaxis",
    description: "Fetal lie and presentation check, second Td dose, maternal hemoglobin screening",
  },
  {
    week: 36,
    title: "ANC Contact 6 - Birth Plan & Term Preparation",
    description: "Confirm cephalic presentation, birth plan & emergency readiness discussion, GBS screening",
  },
  {
    week: 38,
    title: "ANC Contact 7 - Term Fetal Wellbeing Assessment",
    description: "Fetal heart rate auscultation, fetal movement tracking, cervical readiness assessment",
  },
  {
    week: 40,
    title: "ANC Contact 8 - Due Date Assessment & Delivery Standby",
    description: "Assessment at expected delivery date (EDD), amniotic fluid check, labor induction standby",
  },
];

function toAntenatalWire(row: AntenatalEnrollmentRow): AntenatalEnrollmentWire {
  return {
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    bookedAt: row.bookedAt.toISOString(),
    reason: row.reason as AntenatalEnrollmentWire["reason"],
    ...(row.complicationNote === null ? {} : { complicationNote: row.complicationNote }),
    obstetrician: row.obstetricianName,
    ...(row.lmp === null ? {} : { lmp: toDateKey(row.lmp) }),
    lmpSource: row.lmpSource as AntenatalEnrollmentWire["lmpSource"],
    edd: toDateKey(row.edd),
    fatherName: row.fatherName,
    fatherPhone: row.fatherPhone,
    ...(row.fatherBloodGroup === null ? {} : { fatherBloodGroup: row.fatherBloodGroup }),
    ...(row.gravida === null ? {} : { gravida: row.gravida }),
    ...(row.para === null ? {} : { para: row.para }),
    ...(row.miscarriages === null ? {} : { miscarriages: row.miscarriages }),
    ...(row.packagePlan === null ? {} : { packagePlan: row.packagePlan }),
    ...(row.visits && Array.isArray(row.visits) && row.visits.length > 0
      ? { visits: row.visits as AntenatalVisitWire[] }
      : {}),
  };
}

/** `GET /api/v1/antenatal` — the enrollment list, newest booking first. */
export function listAntenatalEnrollments(
  query: AntenatalQuery,
): Promise<AntenatalEnrollmentWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findAntenatalEnrollments(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      return rows.map(toAntenatalWire);
    },
    { facilityId },
  );
}

export function createAntenatalEnrollment(
  input: CreateAntenatalEnrollmentInput,
): Promise<AntenatalEnrollmentWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
      if (!patient) throw new NotFoundError("Patient", input.patient);
      const now = new Date();
      const lmpDate = input.lmp ? new Date(`${input.lmp}T00:00:00.000Z`) : null;
      let eddDate: Date;
      if (input.edd) {
        eddDate = new Date(`${input.edd}T00:00:00.000Z`);
      } else if (lmpDate) {
        // EDD is LMP + 280 days
        eddDate = new Date(lmpDate.getTime() + 280 * 24 * 60 * 60 * 1000);
      } else {
        // Default to now + 240 days
        eddDate = new Date(now.getTime() + 240 * 24 * 60 * 60 * 1000);
      }

      const visits: AntenatalVisitWire[] = [];

      if (input.scheduleVisits !== false) {
        // Query existing appointments to generate sequential appointment IDs
        const existingApts = await tx.appointment.findMany({
          where: { facilityId },
        });

        let highestSeq = existingApts.reduce((max, apt) => {
          const match = apt.appointmentId.match(/^APT\/\d{2}\/\d{2}\/([0-9]{4})$/);
          return match ? Math.max(max, Number(match[1])) : max;
        }, 100);

        const baseLmpMs = (lmpDate ?? new Date(eddDate.getTime() - 280 * 24 * 60 * 60 * 1000)).getTime();

        for (let i = 0; i < ANC_MILESTONES.length; i++) {
          const milestone = ANC_MILESTONES[i]!;
          const targetTime = new Date(baseLmpMs + milestone.week * 7 * 24 * 60 * 60 * 1000);
          targetTime.setUTCHours(9, 0, 0, 0);

          // If milestone is already in the past, schedule booking visit for tomorrow at 09:00
          let aptTime = targetTime;
          if (aptTime.getTime() < now.getTime()) {
            if (i === 0) {
              aptTime = new Date(now.getTime() + 24 * 60 * 60 * 1000);
              aptTime.setUTCHours(9, 0, 0, 0);
            }
          }

          highestSeq++;
          const iso = aptTime.toISOString();
          const prefix = `APT/${iso.slice(2, 4)}/${iso.slice(5, 7)}/`;
          const appointmentId = `${prefix}${String(highestSeq).padStart(4, "0")}`;

          await tx.appointment.create({
            data: {
              id: newId(),
              facilityId,
              appointmentId,
              patientId: patient.id,
              clinicId: null,
              clinicianId: null,
              roomResourceId: null,
              department: "Antenatal Care",
              appointmentType: i === 0 ? "Regular visit" : "Follow up visit",
              state: "Confirmed",
              startsAt: aptTime,
              endsAt: new Date(aptTime.getTime() + 30 * 60_000),
              durationMinutes: 30,
              walkIn: false,
              notes: `${milestone.title} (${milestone.week} Weeks) — ${milestone.description} [ANC Booking: ${patient.emrId}]`,
              checkedIn: false,
            },
          });

          visits.push({
            visitNumber: i + 1,
            week: milestone.week,
            title: milestone.title,
            description: milestone.description,
            scheduledDate: toDateKey(aptTime),
            appointmentId,
            status: "Scheduled",
          });
        }
      }

      const row = await upsertAntenatalEnrollmentRow(tx, {
        id: newId(),
        facilityId,
        patientId: patient.id,
        reason: input.reason,
        complicationNote: input.complicationNote ?? null,
        obstetricianName: input.obstetrician,
        lmp: lmpDate,
        lmpSource: input.lmpSource,
        edd: eddDate,
        fatherName: input.fatherName,
        fatherPhone: input.fatherPhone,
        fatherBloodGroup: input.fatherBloodGroup ?? null,
        gravida: input.gravida ?? null,
        para: input.para ?? null,
        miscarriages: input.miscarriages ?? null,
        packagePlan: input.packagePlan ?? null,
        visits: visits as any,
        bookedAt: now,
      });

      await writeAudit(tx, {
        action: "antenatal.enrolled",
        entityType: "antenatal_enrollment",
        entityId: row.id,
        businessId: patient.emrId,
        after: { ...input, scheduledVisitsCount: visits.length },
      });

      return toAntenatalWire(row);
    },
    { facilityId },
  );
}