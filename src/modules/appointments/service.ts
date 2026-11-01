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
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { keysetWhere, toEnvelope, type Paginated, type SortField } from "../../shared/pagination.js";
import { requireFacilityId } from "../../platform/db/request-context.js";
import { runInTransaction, withReadTransaction } from "../../platform/db/transaction.js";
import { NotFoundError } from "../../platform/errors/index.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { writeAudit } from "../../platform/audit/writer.js";
import {
  appointmentInclude,
  findAppointmentById,
  findPage,
  updateAppointmentRow,
  type AppointmentRow,
} from "./repository.js";
import type {
  AppointmentCreateInput,
  AppointmentListQuery,
  AppointmentUpdateInput,
  AppointmentWire,
} from "./schemas.js";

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
    ...(row.patient.phone ? { patientPhone: row.patient.phone } : {}),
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

function createAppointmentId(startsAt: Date, rows: readonly { appointmentId: string }[]): string {
  const iso = startsAt.toISOString();
  const prefix = `APT/${iso.slice(2, 4)}/${iso.slice(5, 7)}/`;
  const highest = rows.reduce((max, row) => {
    const match = row.appointmentId.match(/^APT\/\d{2}\/\d{2}\/([0-9]{4})$/);
    if (match === null) return max;
    return Math.max(max, Number(match[1]));
  }, 101);
  return `${prefix}${String(highest + 1).padStart(4, "0")}`;
}

/** `POST /api/v1/appointments` — create a booking for a live patient. */
export async function createAppointment(input: AppointmentCreateInput): Promise<AppointmentWire> {
  const facilityId = requireFacilityId();

  return runInTransaction(async (tx) => {
    const patient = await tx.patient.findFirst({
      where: { facilityId, emrId: input.patientEmrId, deletedAt: null },
    });
    if (patient === null) throw new NotFoundError("Patient", input.patientEmrId);

    if (input.clinicId !== undefined) {
      const clinic = await tx.clinic.findMany({ where: { facilityId, id: input.clinicId } });
      if (clinic.length === 0) throw new NotFoundError("Clinic", input.clinicId);
    }

    if (input.clinicianId !== undefined) {
      const clinician = await tx.user.findUnique({ where: { id: input.clinicianId } });
      if (clinician === null) throw new NotFoundError("Clinician", input.clinicianId);
    }

    if (input.roomResourceId !== undefined) {
      const room = await tx.resource.findMany({ where: { facilityId, id: input.roomResourceId } });
      if (room.length === 0) throw new NotFoundError("Room", input.roomResourceId);
    }

    const startsAt = new Date(input.startsAt);
    const durationMinutes = input.durationMinutes ?? 20;
    const existingRows = await tx.appointment.findMany({ where: { facilityId } });
    const appointmentId = createAppointmentId(startsAt, existingRows);

    const created = await tx.appointment.create({
      data: {
        id: randomUUID(),
        facilityId,
        appointmentId,
        patientId: patient.id,
        clinicId: input.clinicId ?? null,
        clinicianId: input.clinicianId ?? null,
        roomResourceId: input.roomResourceId ?? null,
        department: input.department ?? null,
        appointmentType: input.appointmentType,
        state: input.state ?? "Confirmed",
        startsAt,
        endsAt: new Date(startsAt.getTime() + durationMinutes * 60_000),
        durationMinutes,
        walkIn: input.walkIn ?? false,
        referredBy: input.referredBy ?? null,
        referralCompanyId: input.referralCompanyId ?? null,
        checkedIn: false,
        checkedInAt: null,
        cancelledAt: null,
        cancelReason: null,
        notes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });

    // Check for core assigned consultation fee and raise a BillLine if configured
    try {
      const facility = await tx.facility.findUnique({
        where: { id: facilityId },
        select: { settings: true },
      });
      const settings = (facility?.settings && typeof facility.settings === "object" ? facility.settings : {}) as Record<string, unknown>;
      const feeAssignments = (settings.feeAssignments && typeof settings.feeAssignments === "object" ? settings.feeAssignments : {}) as Record<string, unknown>;
      const isSpecialist = input.appointmentType === "Specialist" || (Boolean(input.department) && /specialist/i.test(input.department!));
      const feeId = (isSpecialist ? (feeAssignments.consultationSpecialistFee ?? feeAssignments.consultationGopdFee) : (feeAssignments.consultationGopdFee ?? feeAssignments.consultationSpecialistFee)) as string | undefined;
      if (typeof feeId === "string") {
        const feeItem = await tx.feeItem.findFirst({
          where: { facilityId, id: feeId, active: true },
        });
        if (feeItem) {
          const feePrice = typeof feeItem.unitPrice === "number" ? feeItem.unitPrice : Number(feeItem.unitPrice);
          await tx.billLine.create({
            data: {
              id: randomUUID(),
              facilityId,
              patientId: patient.id,
              clinicId: input.clinicId ?? null,
              category: feeItem.category,
              serviceCentre: feeItem.groupName || input.department || "Consultation",
              description: `Consultation Fee: ${feeItem.name}`,
              quantity: 1,
              unitPrice: feePrice,
              discount: 0,
              amount: feePrice,
              orderedAt: startsAt,
              billed: false,
              sourceType: "Appointment",
              sourceId: created.id,
            },
          });
        }
      }
    } catch (err) {
      console.warn("Failed to automatically raise appointment consultation fee bill line:", err);
    }

    const saved = await tx.appointment.findFirst({
      where: { id: created.id },
      include: appointmentInclude,
    });
    if (saved === null) throw new Error("Failed to load created appointment");
    return toAppointmentWire(saved);
  }, { facilityId });
}

/** `PATCH /api/v1/appointments/*id` — update an appointment state, check-in, or schedule. */
export async function updateAppointment(
  idOrBusinessId: string,
  input: AppointmentUpdateInput,
): Promise<AppointmentWire> {
  const facilityId = requireFacilityId();

  return runInTransaction(
    async (tx) => {
      const existing = await findAppointmentById(tx, facilityId, idOrBusinessId);
      if (!existing) {
        throw new NotFoundError("Appointment", idOrBusinessId);
      }

      const patch: Prisma.AppointmentUpdateInput = {};
      let action:
        | "scheduling.appointment_state_changed"
        | "scheduling.appointment_checked_in"
        | "scheduling.appointment_cancelled" = "scheduling.appointment_state_changed";

      if (input.state !== undefined) {
        patch.state = input.state;
      }

      if (input.checkedIn !== undefined) {
        patch.checkedIn = input.checkedIn;
        if (input.checkedIn) {
          patch.checkedInAt = new Date();
          action = "scheduling.appointment_checked_in";
        }
      }

      if (input.cancelled !== undefined) {
        if (input.cancelled) {
          patch.cancelledAt = new Date();
          patch.cancelReason = input.cancelReason ?? "Cancelled by user";
          action = "scheduling.appointment_cancelled";
        } else {
          patch.cancelledAt = null;
          patch.cancelReason = null;
        }
      }

      if (input.startsAt !== undefined) {
        const startsAt = new Date(input.startsAt);
        patch.startsAt = startsAt;
        const duration = input.durationMinutes ?? existing.durationMinutes;
        patch.endsAt = new Date(startsAt.getTime() + duration * 60_000);
      }

      if (input.durationMinutes !== undefined) {
        patch.durationMinutes = input.durationMinutes;
        const startsAt = patch.startsAt ? new Date(patch.startsAt as Date) : existing.startsAt;
        patch.endsAt = new Date(startsAt.getTime() + input.durationMinutes * 60_000);
      }

      if (input.department !== undefined) patch.department = input.department;
      if (input.clinicId !== undefined) {
        patch.clinic = input.clinicId ? { connect: { id: input.clinicId } } : { disconnect: true };
      }
      if (input.clinicianId !== undefined) {
        patch.clinician = input.clinicianId ? { connect: { id: input.clinicianId } } : { disconnect: true };
      }
      if (input.roomResourceId !== undefined) {
        patch.room = input.roomResourceId ? { connect: { id: input.roomResourceId } } : { disconnect: true };
      }
      if (input.notes !== undefined) patch.notes = input.notes;

      const updated = await updateAppointmentRow(tx, facilityId, existing.id, patch);
      if (!updated) throw new NotFoundError("Appointment", idOrBusinessId);

      const ctx = currentContext();
      await writeAudit(
        tx,
        {
          action,
          entityType: "appointment",
          entityId: updated.id,
          businessId: updated.appointmentId,
          before: { state: existing.state, checkedIn: existing.checkedIn },
          after: { state: updated.state, checkedIn: updated.checkedIn, ...input },
        },
        ctx?.requestId ? { requestId: ctx.requestId } : {},
      );

      return toAppointmentWire(updated);
    },
    { facilityId },
  );
}

/** `GET /api/v1/appointments/*id` — read single appointment details. */
export function getAppointment(idOrBusinessId: string): Promise<AppointmentWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const row = await findAppointmentById(tx, facilityId, idOrBusinessId);
      if (!row) throw new NotFoundError("Appointment", idOrBusinessId);
      return toAppointmentWire(row);
    },
    { facilityId },
  );
}