/**
 * Physiotherapy — service.
 *
 * §1.2's physiotherapy read surface, one plain `{ data }` list (the page
 * partitions the worklist into upcoming and past itself):
 *
 *   GET /physiotherapy → registrations in registration order, `?patient=`
 *
 * ## Wire `id` is the business id
 *
 * `physiotherapy_sessions.physiotherapyId` (`PT/YY/MM/NNNN`) is the identity
 * the frontend knows; the row UUID has no wire home — same rule as
 * appointments' `APT/…` and admissions' `ADM/…`.
 *
 * ## The contract's optional field is omitted, never `null`
 *
 * `notes` drops out when its column is null — `?:` in `lib/types.ts` means
 * absent.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { nextBusinessId, withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { formatBusinessId, newId } from "../../shared/ids.js";
import { ID_SERIES } from "../../config/constants.js";
import { NotFoundError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import {
  createPhysiotherapySessionRow,
  deletePhysiotherapySessionRow,
  findPatientByEmrOrId,
  findPhysiotherapySessionByRef,
  findPhysiotherapySessions,
  updatePhysiotherapySessionRow,
  type PhysiotherapySessionRow,
} from "./repository.js";
import type {
  CreatePhysiotherapySessionInput,
  PhysiotherapyQuery,
  PhysiotherapySessionWire,
  UpdatePhysiotherapySessionInput,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). The union
 * at the boundary has already proven the value is one of the two; the EMR
 * pattern decides which predicate builds, and the EMR branch requires a live
 * patient — a deleted patient's registrations must not be discoverable.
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

function toPhysiotherapyWire(row: PhysiotherapySessionRow): PhysiotherapySessionWire {
  return {
    id: row.physiotherapyId,
    patientEmrId: row.patient.emrId,
    patientName: `${row.patient.firstName} ${row.patient.lastName}`,
    bookedAt: row.bookedAt.toISOString(),
    sessionsAvailable: row.sessionsAvailable,
    ...(row.sessionsUsed ? { sessionsUsed: row.sessionsUsed } : {}),
    ...(row.dischargedAt ? { dischargedAt: row.dischargedAt.toISOString() } : {}),
    ...(row.outcome ? { outcome: row.outcome } : {}),
    ...(row.notes === null ? {} : { notes: row.notes }),
    ...(row.sessionNotes && Array.isArray(row.sessionNotes) && row.sessionNotes.length > 0
      ? { sessionNotes: row.sessionNotes as NonNullable<PhysiotherapySessionWire["sessionNotes"]> }
      : {}),
  };
}

/** `GET /api/v1/physiotherapy` — the registration list, registration order. */
export function listPhysiotherapySessions(
  query: PhysiotherapyQuery,
): Promise<PhysiotherapySessionWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findPhysiotherapySessions(tx, {
        facilityId,
        ...patientScope(query.patient),
      });
      return rows.map(toPhysiotherapyWire);
    },
    { facilityId },
  );
}

export function createPhysiotherapySession(
  input: CreatePhysiotherapySessionInput,
): Promise<PhysiotherapySessionWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
      if (!patient) throw new NotFoundError("Patient", input.patient);
      const now = new Date();
      const seq = await nextBusinessId(tx, ID_SERIES.PHYSIOTHERAPY.key, ID_SERIES.PHYSIOTHERAPY.period, now);
      const physiotherapyId = formatBusinessId(ID_SERIES.PHYSIOTHERAPY, now, seq);

      const row = await createPhysiotherapySessionRow(tx, {
        id: newId(),
        facilityId,
        physiotherapyId,
        patientId: patient.id,
        bookedAt: input.bookedAt ?? now,
        sessionsAvailable: input.sessionsAvailable,
        sessionsUsed: 0,
        notes: input.notes ?? null,
      });

      await writeAudit(tx, {
        action: "physiotherapy.session_booked",
        entityType: "physiotherapy_session",
        entityId: row.id,
        businessId: physiotherapyId,
        after: { ...input },
      });

      return toPhysiotherapyWire(row);
    },
    { facilityId },
  );
}

export function updatePhysiotherapySession(
  idOrBusinessId: string,
  input: UpdatePhysiotherapySessionInput,
): Promise<PhysiotherapySessionWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const existing = await findPhysiotherapySessionByRef(tx, facilityId, idOrBusinessId);
      if (!existing) throw new NotFoundError("PhysiotherapySession", idOrBusinessId);

      let sessionsAvailable = existing.sessionsAvailable;
      let sessionsUsed = existing.sessionsUsed ?? 0;
      let dischargedAt = existing.dischargedAt ?? null;
      let outcome = existing.outcome ?? null;
      let notes = existing.notes;
      const sessionNotes = Array.isArray(existing.sessionNotes) ? [...existing.sessionNotes] : [];

      if (input.sessionsAvailable !== undefined) {
        sessionsAvailable = input.sessionsAvailable;
      }
      if (input.addSessions) {
        sessionsAvailable += input.addSessions;
      }
      if (input.deductSession) {
        if (sessionsAvailable > 0) {
          sessionsAvailable -= 1;
        }
        sessionsUsed += 1;
      }
      if (input.notes !== undefined) {
        notes = input.notes;
      }
      if (input.discharge) {
        sessionsAvailable = 0;
        dischargedAt = new Date();
        outcome = "Discharged with home programme";
      }
      if (input.sessionNote) {
        sessionNotes.push({
          at: new Date().toISOString(),
          note: input.sessionNote,
        });
      }

      const updated = await updatePhysiotherapySessionRow(tx, existing.id, {
        sessionsAvailable,
        sessionsUsed,
        dischargedAt,
        outcome,
        notes,
        sessionNotes: sessionNotes as any,
      });

      await writeAudit(tx, {
        action: "physiotherapy.session_updated",
        entityType: "physiotherapy_session",
        entityId: existing.id,
        businessId: existing.physiotherapyId,
        after: { sessionsAvailable, sessionsUsed, outcome },
      });

      return toPhysiotherapyWire(updated);
    },
    { facilityId },
  );
}

export function deletePhysiotherapySession(idOrBusinessId: string): Promise<void> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const existing = await findPhysiotherapySessionByRef(tx, facilityId, idOrBusinessId);
      if (!existing) throw new NotFoundError("PhysiotherapySession", idOrBusinessId);

      await deletePhysiotherapySessionRow(tx, existing.id);

      await writeAudit(tx, {
        action: "physiotherapy.session_deleted",
        entityType: "physiotherapy_session",
        entityId: existing.id,
        businessId: existing.physiotherapyId,
      });
    },
    { facilityId },
  );
}