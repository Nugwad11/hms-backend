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
import { withReadTransaction } from "../../platform/db/transaction.js";
import { toDateKey } from "../../shared/datetime.js";
import { findAntenatalEnrollments, type AntenatalEnrollmentRow } from "./repository.js";
import type { AntenatalEnrollmentWire, AntenatalQuery } from "./schemas.js";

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