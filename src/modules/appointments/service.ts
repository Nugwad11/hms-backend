/**
 * Appointments — service.
 *
 * Two read endpoints, both tenant-scoped and both inside a read transaction
 * (`SET LOCAL app.current_facility` + `readOnly`) so RLS sees the right tenant.
 * The tenant comes from the ambient request context (`requireFacilityId()`,
 * set by `authenticate` from the token's `fac` claim).
 *
 * Sorting is `startsAt ASC, id ASC` — a booking grid reads chronologically,
 * which is how the contract's primary `appointments` export is ordered. The
 * frontend's `appointmentsFor()` re-sorts its own copy for the patient view, so
 * a per-patient request keeps the same ordering rather than branching the API
 * on an audience.
 */
import { keysetWhere, toEnvelope, type Paginated, type SortField } from "../../shared/pagination.js";
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { findPage, type AppointmentRow } from "./repository.js";
import type { AppointmentListQuery, AppointmentWire } from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

const APPOINTMENT_ORDER: readonly SortField[] = [
  { field: "startsAt", direction: "asc" },
  { field: "id", direction: "asc", unique: true },
];

/**
 * The mock's clinician strings ("Dr. A. Okonkwo") are display names; the real
 * source is the `users` row, so we compose one from its parts. `title` is
 * optional ("Dr.", "Mrs.", …), so a titled clinician reads naturally.
 */
function clinicianName(clinician: NonNullable<AppointmentRow["clinician"]>): string {
  return [clinician.title, clinician.firstName, clinician.lastName].filter(Boolean).join(" ");
}

function toAppointmentWire(row: AppointmentRow): AppointmentWire {
  return {
    id: row.appointmentId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    clinic: row.clinic?.name ?? null,
    department: row.department,
    clinician: row.clinician === null ? null : clinicianName(row.clinician),
    // Optional in the contract: omit, do not send null.
    ...(row.room === null ? {} : { room: row.room.name }),
    type: row.appointmentType as AppointmentWire["type"],
    state: row.state as AppointmentWire["state"],
    start: row.startsAt.toISOString(),
    durationMinutes: row.durationMinutes,
    walkIn: row.walkIn,
    ...(row.referredBy === null ? {} : { referredBy: row.referredBy }),
    ...(row.referralCompany === null ? {} : { referralCompany: row.referralCompany.name }),
    checkedIn: row.checkedIn,
  };
}

/**
 * The `?patient=` filter. `z.union([patientEmrIdSchema, z.uuid()])` already
 * guarantees the value is one of the two shapes at the boundary; the union's
 * *strict* discriminator is the EMR pattern, so re-testing it here is what
 * decides which predicate to build. The EMR branch also requires the patient
 * to be live — a deleted patient's record must not be discoverable.
 */
function patientScope(patient: string | undefined): Record<string, unknown> {
  if (patient === undefined) return {};
  return PATIENT_EMR_ID.test(patient)
    ? { patient: { emrId: patient, deletedAt: null } }
    : { patientId: patient };
}

function pageAppointments(
  query: AppointmentListQuery,
  scope: Record<string, unknown>,
): Promise<Paginated<AppointmentWire>> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      // `cancelledAt` is the "not on the grid anymore" flag — the booking is
      // kept for audit (`cancelReason`, the encounter link), but it is not a
      // schedulable slot.
      const base: Record<string, unknown> = { facilityId, cancelledAt: null, ...scope };
      const where = keysetWhere(base, APPOINTMENT_ORDER, query.cursor);
      const rows = await findPage(tx, {
        where: where ?? base,
        orderBy: APPOINTMENT_ORDER.map((f) => ({ [f.field]: f.direction })),
        take: query.limit + 1,
      });
      const envelope = toEnvelope({
        rows,
        limit: query.limit,
        orderBy: [...APPOINTMENT_ORDER],
        sortValuesOf: (row) => [row.startsAt.toISOString(), row.id],
      });
      return { ...envelope, data: envelope.data.map(toAppointmentWire) };
    },
    { facilityId },
  );
}

/** `GET /api/v1/appointments` — the booking grid, optional `?patient=` filter. */
export function listAppointments(query: AppointmentListQuery): Promise<Paginated<AppointmentWire>> {
  return pageAppointments(query, patientScope(query.patient));
}

/** `GET /api/v1/appointments/loss-follow-ups` — missed appointments to chase. */
export function listMissedAppointments(query: AppointmentListQuery): Promise<Paginated<AppointmentWire>> {
  return pageAppointments(query, { state: "Missed" });
}