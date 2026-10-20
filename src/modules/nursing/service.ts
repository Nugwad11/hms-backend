/**
 * Nursing — service.
 *
 * §1.2's five nursing read surfaces, all plain `{ data }` lists (an observation
 * chart, a task board, a MAR chart, a balance chart and an event log are each
 * rendered whole for one patient or one ward; paging them would be ceremony
 * over a bounded shift's worth of rows):
 *
 *   GET /vital-readings  → observations newest-first, `?patient=`
 *   GET /clinical-tasks  → Overdue → Due → Completed, newest start first
 *   GET /mar             → doses in due order, `?patient=`
 *   GET /fluid-balance   → entries chronologically, `?patient=`
 *   GET /special-events  → events newest-first, `?patient=`
 *
 * ## EWS is derived here, never read (ADR-013)
 *
 * `vital_readings` deliberately stores no score: the schema comment says "EWS
 * is derived on read". Every vitals row is scored through `domain/ews.ts` —
 * the verbatim port of `lib/ews.ts` — as it maps to the wire, so the client
 * receives `ews: { score, level, label }` and there is exactly one
 * implementation of the banding.
 *
 * ## A voided observation is not an observation
 *
 * `vital_readings.voidedAt` marks a row entered in error ("Observations are
 * corrected by amendment, never updated destructively"). A voided row is the
 * tombstone of a reading that no longer stands — surfacing it on the chart
 * would show a value the ward has formally withdrawn — so every read here
 * requires `voidedAt: null`. Whether the *superseded* row of an amendment is
 * voided is a write-path decision; the read side only honours the flag.
 *
 * ## Ordering mirrors the consumers, not the tables
 *
 * The repository already returns each list in its consumer's time order; the
 * one client-side re-sort — the clinical-tasks page's status rank — is a
 * **stable** sort applied after mapping, exactly as encounters applies its
 * open-rank, so the repository's `startsAt DESC` survives inside each rank.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction, withTenantTransaction } from "../../platform/db/transaction.js";
import { newId } from "../../shared/ids.js";
import { NotFoundError } from "../../platform/errors/index.js";
import { writeAudit } from "../../platform/audit/writer.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { ewsFrom } from "./domain/ews.js";
import {
  createClinicalTaskRow,
  createMarEntryRow,
  createSpecialEventRow,
  findClinicalTasks,
  findFluidEntries,
  findMarEntries,
  findPatientByEmrOrId,
  findSpecialEvents,
  findVitalReadings,
  type ClinicalTaskRow,
  type FluidEntryRow,
  type MarEntryRow,
  type SpecialEventRow,
  type VitalReadingRow,
} from "./repository.js";
import type {
  ClinicalTaskWire,
  CreateClinicalTaskInput,
  CreateMarEntryInput,
  CreateSpecialEventInput,
  FluidEntryWire,
  MarEntryWire,
  NursingListQuery,
  SpecialEventWire,
  UpdateClinicalTaskInput,
  VitalReadingWire,
} from "./schemas.js";

/** Patient EMR ids are `EMR/YY/MM/NNNN` — matches `patientEmrIdSchema`. */
const PATIENT_EMR_ID = /^EMR\/\d{2}\/\d{2}\/\d{4}$/;

/**
 * The `?patient=` filter (ADR-004: accept either shape on input). One shape
 * serves all five models: each relates `patient` identically (nullable only on
 * `special_events`, where a null `patientId` fails both branches — correctly,
 * since a ward event belongs to no patient). The union at the boundary has
 * already proven the value is one of the two; the EMR pattern decides which
 * predicate builds, and the EMR branch requires a live patient — a deleted
 * patient's record must not be discoverable.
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

/** The §1.2 embed: `patientName` beside the EMR id on every clinical list. */
function patientNames(patient: { emrId: string; firstName: string; lastName: string }): {
  patientEmrId: string;
  patientName: string;
} {
  return {
    patientEmrId: patient.emrId,
    patientName: `${patient.firstName} ${patient.lastName}`,
  };
}

function toVitalReadingWire(row: VitalReadingRow): VitalReadingWire {
  const avpu = row.avpu as VitalReadingWire["avpu"];
  return {
    id: row.id,
    ...patientNames(row.patient),
    recordedAt: row.recordedAt.toISOString(),
    recordedBy: row.recordedByName,
    respiratoryRate: row.respiratoryRate,
    oxygenSaturation: row.oxygenSaturation,
    temperature: row.temperature,
    systolic: row.systolic,
    diastolic: row.diastolic,
    pulse: row.pulse,
    avpu,
    // ADR-013: scored from these very numbers as the row maps to the wire.
    // `diastolic` rides along for the alert detail line; NEWS bands on the
    // systolic value alone (see `domain/ews.ts`).
    ews: ewsFrom({
      respiratoryRate: row.respiratoryRate,
      oxygenSaturation: row.oxygenSaturation,
      temperature: row.temperature,
      systolic: row.systolic,
      pulse: row.pulse,
      avpu,
      diastolic: row.diastolic,
    }),
  };
}

/**
 * 0 for Overdue, 1 for Due, 2 otherwise — the clinical-tasks page's `rank`
 * copied verbatim, so the API's order and the board's order cannot drift.
 */
function taskRank(status: string): number {
  return status === "Overdue" ? 0 : status === "Due" ? 1 : 2;
}

function toClinicalTaskWire(row: ClinicalTaskRow): ClinicalTaskWire {
  return {
    id: row.id,
    ...patientNames(row.patient),
    category: row.category as ClinicalTaskWire["category"],
    taskCount: row.taskCount,
    interval: row.interval,
    startTime: row.startsAt.toISOString(),
    completedCount: row.completedCount,
    // Optional in the contract: omit, do not send null.
    ...(row.lastReading === null ? {} : { lastReading: row.lastReading }),
    status: row.status as ClinicalTaskWire["status"],
  };
}

function toMarEntryWire(row: MarEntryRow): MarEntryWire {
  // The schema keeps the two apart — `notAdministeredReason` is the structured
  // field, `comment` the free note — but the contract has one `comment`, and
  // the mock's "Not administered" row (MAR-04) puts the reason there. One wire
  // field serves both: the free note wins when both were recorded.
  const comment = row.comment ?? row.notAdministeredReason;
  return {
    id: row.id,
    ...patientNames(row.patient),
    drug: row.drug,
    strength: row.strength,
    frequency: row.frequency,
    route: row.route,
    dueAt: row.dueAt.toISOString(),
    status: row.status as MarEntryWire["status"],
    ...(row.doseGiven === null ? {} : { doseGiven: row.doseGiven }),
    ...(comment === null ? {} : { comment }),
    prn: row.prn,
    timesGiven: row.timesGiven,
  };
}

function toFluidEntryWire(row: FluidEntryRow): FluidEntryWire {
  return {
    id: row.id,
    ...patientNames(row.patient),
    direction: row.direction as FluidEntryWire["direction"],
    route: row.route,
    volumeMl: row.volumeMl,
    recordedAt: row.recordedAt.toISOString(),
    recordedBy: row.recordedByName,
  };
}

function toSpecialEventWire(row: SpecialEventRow): SpecialEventWire {
  return {
    id: row.id,
    // A ward-level event belongs to no single patient: both §1.2 extras drop
    // out rather than sending nulls the contract types as `string`.
    ...(row.patient === null ? {} : patientNames(row.patient)),
    title: row.title,
    details: row.details,
    at: row.at.toISOString(),
    recordedBy: row.recordedByName,
  };
}

/** `GET /api/v1/vital-readings` — live observations, newest first. */
export function listVitalReadings(query: NursingListQuery): Promise<VitalReadingWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findVitalReadings(tx, {
        facilityId,
        // A voided reading no longer stands (see the file header).
        voidedAt: null,
        ...patientScope(query.patient),
      });
      return rows.map(toVitalReadingWire);
    },
    { facilityId },
  );
}

/** `GET /api/v1/clinical-tasks` — Overdue first, then Due, then Completed. */
export function listClinicalTasks(query: NursingListQuery): Promise<ClinicalTaskWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findClinicalTasks(tx, { facilityId, ...patientScope(query.patient) });
      // Stable sort: the repository's `startsAt DESC` is preserved within each
      // rank group, which is exactly the page's secondary `startTime` key.
      return rows.map(toClinicalTaskWire).sort((a, b) => taskRank(a.status) - taskRank(b.status));
    },
    { facilityId },
  );
}

/** `GET /api/v1/mar` — the medication administration record in due order. */
export function listMarEntries(query: NursingListQuery): Promise<MarEntryWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findMarEntries(tx, { facilityId, ...patientScope(query.patient) });
      return rows.map(toMarEntryWire);
    },
    { facilityId },
  );
}

/** `GET /api/v1/fluid-balance` — inputs and outputs, chronological. */
export function listFluidEntries(query: NursingListQuery): Promise<FluidEntryWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findFluidEntries(tx, { facilityId, ...patientScope(query.patient) });
      return rows.map(toFluidEntryWire);
    },
    { facilityId },
  );
}

/** `GET /api/v1/special-events` — ward- and patient-level events, newest first. */
export function listSpecialEvents(query: NursingListQuery): Promise<SpecialEventWire[]> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const rows = await findSpecialEvents(tx, { facilityId, ...patientScope(query.patient) });
      return rows.map(toSpecialEventWire);
    },
    { facilityId },
  );
}

export function createClinicalTask(input: CreateClinicalTaskInput): Promise<ClinicalTaskWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
      if (!patient) throw new NotFoundError("Patient", input.patient);
      const now = new Date();
      const row = await createClinicalTaskRow(tx, {
        id: newId(),
        facilityId,
        patientId: patient.id,
        category: input.category,
        taskCount: input.taskCount,
        interval: input.interval,
        intervalMinutes: input.intervalMinutes,
        startsAt: input.startsAt ?? now,
        status: input.status,
      });

      await writeAudit(tx, {
        action: "nursing.task_scheduled",
        entityType: "clinical_task",
        entityId: row.id,
        businessId: patient.emrId,
        after: { ...input },
      });

      return toClinicalTaskWire(row);
    },
    { facilityId },
  );
}

export function updateClinicalTask(
  id: string,
  input: UpdateClinicalTaskInput,
): Promise<ClinicalTaskWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const existing = await tx.clinicalTask.findFirst({
        where: { id, facilityId },
        include: { patient: { select: { emrId: true, firstName: true, lastName: true } } },
      });
      if (!existing) throw new NotFoundError("ClinicalTask", id);

      let completedCount = input.completedCount ?? existing.completedCount;
      if (input.incrementCompleted) {
        completedCount = existing.completedCount + 1;
      }
      let status = input.status ?? existing.status;
      if (completedCount >= existing.taskCount && !input.status) {
        status = "Completed";
      }

      const now = new Date();
      const updated = await tx.clinicalTask.update({
        where: { id },
        data: {
          completedCount,
          lastReading: input.lastReading !== undefined ? input.lastReading : existing.lastReading,
          lastCompletedAt: input.incrementCompleted || input.lastReading ? now : existing.lastCompletedAt,
          status,
          completedAt: status === "Completed" ? (existing.completedAt ?? now) : null,
        },
        include: { patient: { select: { emrId: true, firstName: true, lastName: true } } },
      });

      await writeAudit(tx, {
        action: "nursing.task_updated",
        entityType: "clinical_task",
        entityId: id,
        businessId: existing.patient.emrId,
        after: { completedCount, status, lastReading: updated.lastReading },
      });

      return toClinicalTaskWire(updated);
    },
    { facilityId },
  );
}

export function deleteClinicalTask(id: string): Promise<void> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const existing = await tx.clinicalTask.findFirst({
        where: { id, facilityId },
      });
      if (!existing) throw new NotFoundError("ClinicalTask", id);
      await tx.clinicalTask.delete({ where: { id } });
      await writeAudit(tx, {
        action: "nursing.task_deleted",
        entityType: "clinical_task",
        entityId: id,
        businessId: existing.patientId,
      });
    },
    { facilityId },
  );
}

export function createSpecialEvent(input: CreateSpecialEventInput): Promise<SpecialEventWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      let patientId: string | undefined;
      let patientEmrId: string | undefined;
      if (input.patient) {
        const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
        if (!patient) throw new NotFoundError("Patient", input.patient);
        patientId = patient.id;
        patientEmrId = patient.emrId;
      }
      const ctx = currentContext();
      const authorName = ctx?.actor?.displayName ?? "Staff";
      const now = new Date();
      const row = await createSpecialEventRow(tx, {
        id: newId(),
        facilityId,
        patientId: patientId ?? null,
        title: input.title,
        details: input.details,
        at: input.at ?? now,
        recordedById: ctx?.actor?.userId ?? null,
        recordedByName: authorName,
      });

      await writeAudit(tx, {
        action: "nursing.special_event_recorded",
        entityType: "special_event",
        entityId: row.id,
        businessId: patientEmrId ?? "facility",
        after: { ...input },
      });

      return toSpecialEventWire(row);
    },
    { facilityId },
  );
}

export function createMarEntry(input: CreateMarEntryInput): Promise<MarEntryWire> {
  const facilityId = requireFacilityId();
  return withTenantTransaction(
    async (tx) => {
      const patient = await findPatientByEmrOrId(tx, facilityId, input.patient);
      if (!patient) throw new NotFoundError("Patient", input.patient);
      const now = new Date();
      const row = await createMarEntryRow(tx, {
        id: newId(),
        facilityId,
        patientId: patient.id,
        drug: input.drug,
        strength: input.strength ?? null,
        frequency: input.frequency,
        route: input.route,
        dueAt: input.dueAt ?? now,
        status: input.status,
        doseGiven: input.doseGiven ?? null,
        comment: input.comment ?? null,
        prn: input.prn,
        timesGiven: input.timesGiven,
      });

      await writeAudit(tx, {
        action: "nursing.mar_administered",
        entityType: "mar_entry",
        entityId: row.id,
        businessId: patient.emrId,
        after: { ...input },
      });

      return toMarEntryWire(row);
    },
    { facilityId },
  );
}
