/**
 * Transactional outbox — ADR-012.
 *
 * The problem it solves: approving a lab result should notify the ordering
 * clinician, and a critical value should page someone. Writing the notification
 * inside the same transaction couples the laboratory module to the notification
 * module; writing it afterwards can lose it if the process dies in between.
 *
 * So module A writes an `OutboxEvent` row *inside its own transaction*, and a
 * separate worker claims the row and calls module B's public interface. Nothing
 * is lost, no distributed transaction exists, and modules stay decoupled.
 *
 * `eventId` is the idempotency key: a replayed delivery is a no-op.
 */
import type { Prisma } from "@prisma/client";
import type { Tx } from "./prisma.js";
import { getContext, requireFacilityId } from "./request-context.js";

/** The contract every cross-module event conforms to. */
export interface DomainEvent<TPayload = unknown> {
  /** e.g. `lab.result_approved`. Namespaced by module, verb last (§4.4). */
  type: string;
  /** The entity the event is about, for the audit trail. */
  aggregateType: string;
  aggregateId: string;
  payload: TPayload;
  /**
   * Set by the caller when a business key already identifies this event.
   * Without it a UUID is generated, which means a replayed job enqueues twice.
   */
  eventId?: string;
  /** Delay processing, for a "notify in 15 minutes" style rule. */
  availableInSeconds?: number;
}

/** Events the system emits. Adding one is a deliberate act, not an accident. */
export const EVENT_TYPES = {
  LAB_RESULT_APPROVED: "lab.result_approved",
  LAB_RESULT_CRITICAL: "lab.result_critical",
  LAB_REQUEST_REJECTED: "lab.request_rejected",
  IMAGING_REQUEST_APPROVED: "imaging.request_approved",
  PRESCRIPTION_DISPENSED: "prescription.dispensed",
  PRESCRIPTION_ALLERGY_ALERT: "prescription.allergy_alert",
  PRESCRIPTION_SUBSTITUTED: "prescription.substituted",
  ENCOUNTER_SIGNED: "encounter.signed",
  ADMISSION_ADMITTED: "admission.admitted",
  ADMISSION_DISCHARGED: "admission.discharged",
  BED_ASSIGNED: "bed.assigned",
  VITAL_EWS_DANGER: "vital.ews_danger",
  CLINICAL_TASK_OVERDUE: "clinical_task.overdue",
  MAR_NOT_ADMINISTERED: "mar.not_administered",
  CLAIM_APPROVED: "claim.approved",
  CLAIM_PAID: "claim.paid",
  WRITE_OFF_REQUESTED: "billing.write_off_requested",
  REFERRAL_RECEIVED: "referral.received",
  PATIENT_REGISTERED: "patient.registered",
  BREAK_GLASS_ACCESS: "auth.break_glass",
} as const;

export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

/**
 * Enqueues an event inside the caller's transaction.
 *
 * MUST be called with the same `tx` as the business write — that is what makes
 * the enqueue atomic with the change. Calling it with the ambient client instead
 * would open a second transaction and reintroduce the lost-event problem.
 */
export async function publish<TPayload>(
  tx: Tx,
  event: DomainEvent<TPayload>,
): Promise<{ id: string; eventId: string }> {
  const facilityId = requireFacilityId();
  const context = getContext();
  const id = crypto.randomUUID();
  const eventId = event.eventId ?? crypto.randomUUID();

  const availableAt = event.availableInSeconds
    ? new Date(Date.now() + event.availableInSeconds * 1000)
    : new Date();

  const row = await tx.outboxEvent.create({
    data: {
      id,
      facilityId,
      eventType: event.type,
      eventId,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payload: event.payload as Prisma.InputJsonValue,
      actorId: context?.actor?.userId ?? null,
      availableAt,
    },
    select: { id: true, eventId: true },
  });

  return row;
}

/** Publishes several events in one go, for a workflow with multiple effects. */
export async function publishAll<TPayload>(
  tx: Tx,
  events: Array<DomainEvent<TPayload>>,
): Promise<Array<{ id: string; eventId: string }>> {
  return Promise.all(events.map((event) => publish(tx, event)));
}

/** Type of a handler registered in the job registry (§4.2 `events.ts`). */
export type EventHandler<TPayload = unknown> = (payload: TPayload, event: EnqueuedEvent) => Promise<void>;

export interface EnqueuedEvent {
  id: string;
  eventId: string;
  type: string;
  facilityId: string;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
  attempts: number;
}

/* -------------------------------------------------------------- delivery */

/**
 * Claims up to `batchSize` undelivered events.
 *
 * `FOR UPDATE SKIP LOCKED` is what allows several worker processes to claim
 * disjoint batches without blocking each other — the standard Postgres pattern
 * for a work queue, and the reason no Redis is needed (ADR-008).
 */
export async function claimEvents(
  tx: Tx,
  facilityId: string | null,
  batchSize = 50,
): Promise<EnqueuedEvent[]> {
  const rows = await tx.$queryRaw<EnqueuedEvent[]>`
    SELECT id, event_id AS "eventId", event_type AS type,
           facility_id AS "facilityId", aggregate_type AS "aggregateType",
           aggregate_id AS "aggregateId", payload, attempts
      FROM outbox_events
     WHERE processed_at IS NULL
       AND available_at <= now()
       AND (${facilityId}::uuid IS NULL OR facility_id = ${facilityId})
     ORDER BY available_at, created_at
     LIMIT ${batchSize}
       FOR UPDATE SKIP LOCKED
  `;
  return rows;
}

export async function markProcessed(tx: Tx, id: string): Promise<void> {
  await tx.outboxEvent.update({
    where: { id },
    data: { processedAt: new Date() },
  });
}

export async function markFailed(tx: Tx, id: string, error: string): Promise<void> {
  await tx.outboxEvent.update({
    where: { id },
    data: { attempts: { increment: 1 }, lastError: error.slice(0, 2000) },
  });
}

/**
 * True when an event has already been handled. Handlers call this first, which
 * is what makes at-least-once delivery safe.
 */
export async function alreadyHandled(tx: Tx, facilityId: string, eventId: string): Promise<boolean> {
  const existing = await tx.notification.findFirst({
    where: { facilityId, eventId },
    select: { id: true },
  });
  return existing !== null;
}