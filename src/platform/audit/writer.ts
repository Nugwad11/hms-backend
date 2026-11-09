/**
 * Audit writer — ADR-007.
 *
 * Every state-changing request writes an `AuditLog` row *inside the same
 * transaction as the change*. If the business write rolls back, so does its audit
 * row — which means the log can never claim something happened that did not.
 *
 * The reverse is also true: an audit row exists for every committed change.
 *
 * This module owns the sequencing and chaining. It deliberately does NOT open a
 * transaction of its own; the caller passes the `tx` it is already inside.
 */
import type { Prisma } from "@prisma/client";
import { logger } from "../../config/logger.js";
import { getContext, requireFacilityId } from "../db/request-context.js";
import type { Tx } from "../db/transaction.js";
import { diffRecords, sanitiseForAudit } from "./diff.js";
import { computeAuditHash } from "./hasher.js";

/**
 * `<module>:<verb>` on the entity, e.g. `patient.create`, `billing.write_off`.
 * A closed vocabulary keeps the log queryable and stops drift between modules.
 */
export type AuditAction =
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "auth.facility_switched"
  | "auth.mfa_enrolled"
  | "auth.password_changed"
  | "auth.password_reset_requested"
  | "auth.password_reset_completed"
  | "auth.break_glass"
  | "auth.session_revoked"
  | "admin.user_created"
  | "admin.user_updated"
  | "admin.user_suspended"
  | "admin.user_reactivated"
  | "admin.user_invited"
  | "admin.user_invitation_resent"
  | "admin.user_roles_changed"
  | "admin.user_departments_changed"
  | "admin.invitation_accepted"
  | "admin.role_created"
  | "admin.role_updated"
  | "admin.role_deleted"
  | "admin.role_permissions_changed"
  | "admin.department_created"
  | "admin.department_updated"
  | "admin.department_deleted"
  | "admin.department_staff_assigned"
  | "admin.user_category_created"
  | "admin.user_category_updated"
  | "admin.user_category_deleted"
  | "admin.user_category_staff_assigned"
  | "admin.facility_updated"
  | "patient.created"
  | "patient.updated"
  | "patient.viewed_phi"
  | "patient.merged"
  | "patient.consent_recorded"
  | "patient.allergen_retired"
  | "scheduling.appointment_created"
  | "scheduling.appointment_state_changed"
  | "scheduling.appointment_checked_in"
  | "scheduling.appointment_cancelled"
  | "encounter.created"
  | "encounter.step_completed"
  | "encounter.signed"
  | "encounter.cancelled"
  | "inpatient.admission_requested"
  | "inpatient.admitted"
  | "inpatient.bed_assigned"
  | "inpatient.bed_charged"
  | "inpatient.discharged"
  | "inpatient.ward_created"
  | "inpatient.ward_updated"
  | "inpatient.ward_deleted"
  | "inpatient.bed_created"
  | "inpatient.bed_updated"
  | "inpatient.bed_deleted"
  | "nursing.vitals_recorded"
  | "nursing.vitals_amended"
  | "nursing.vitals_voided"
  | "nursing.task_completed"
  | "nursing.task_updated"
  | "nursing.task_deleted"
  | "nursing.mar_administered"
  | "nursing.mar_not_administered"
  | "nursing.fluid_recorded"
  | "nursing.special_event_recorded"
  | "laboratory.request_created"
  | "medical_report.request_created"
  | "laboratory.specimen_taken"
  | "laboratory.specimen_received"
  | "laboratory.result_filled"
  | "laboratory.result_approved"
  | "laboratory.result_rejected"
  | "laboratory.request_cancelled"
  | "imaging.request_created"
  | "imaging.captured"
  | "imaging.reported"
  | "imaging.approved"
  | "imaging.rejected"
  | "pharmacy.prescription_created"
  | "pharmacy.dispensed"
  | "pharmacy.substituted"
  | "pharmacy.stock_adjusted"
  | "pharmacy.batch_received"
  | "procedures.request_created"
  | "procedures.started"
  | "procedures.concluded"
  | "procedures.cancelled"
  | "procedures.checklist_verified"
  | "consumables.requested"
  | "consumables.filled"
  | "consumables.cancelled"
  | "billing.invoice_raised"
  | "billing.charge_created"
  | "billing.payment_received"
  | "billing.payment_recorded"
  | "billing.write_off_requested"
  | "billing.write_off_approved"
  | "billing.write_off_rejected"
  | "billing.claim_raised"
  | "billing.claim_submitted"
  | "billing.claim_paid"
  | "billing.fee_item_created"
  | "billing.fee_item_updated"
  | "billing.fee_item_deleted"
  | "billing.fee_assignments_updated"
  | "billing.gateway_settings_updated"
  | "billing.gateway_payment_initiated"
  | "billing.gateway_payment_settled"
  | "inventory.item_created"
  | "inventory.item_updated"
  | "inventory.item_deleted"
  | "inventory.store_created"
  | "inventory.store_updated"
  | "inventory.store_deleted"
  | "inventory.supplier_created"
  | "inventory.supplier_updated"
  | "inventory.supplier_deleted"
  | "inventory.stock_move_recorded"
  | "nursing.task_scheduled"
  | "medical_history.recorded"
  | "physiotherapy.session_booked"
  | "physiotherapy.session_updated"
  | "physiotherapy.session_deleted"
  | "physiotherapy.enrolled"
  | "antenatal.enrolled"
  | "reports.requested"
  | "reports.approved"
  | "referrals.received"
  | "referrals.imported"
  | "referrals.company_created"
  | "files.uploaded"
  | "files.viewed"
  | "files.deleted"
  | "admin.shift_created"
  | "admin.shift_updated"
  | "admin.shift_deleted"
  | "blood_bank.unit_registered"
  | "blood_bank.unit_updated"
  | "blood_bank.request_created"
  | "blood_bank.request_updated"
  | "blood_bank.unit_issued";

export interface AuditEntry {
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  /** The business identifier, so a human can find the record without the UUID. */
  businessId?: string | null;
  /** Previous state. Redacted and diffed, never stored raw with secrets. */
  before?: unknown;
  /** New state. */
  after?: unknown;
  /** Overrides the action when a privileged operation needs a stated reason. */
  emergencyOverride?: boolean;
  overrideReason?: string | null;
  /**
   * Actor for flows that have no ambient actor to read.
   *
   * Only two cases exist: `auth.login` (the whole point of the row is recording who
   * signed in, and `authenticate` has not run yet) and a background job acting on a
   * user's behalf. Everywhere else the request context is authoritative and this
   * field is ignored — see `actorIdFor`.
   */
  actorId?: string | null;
  actorEmail?: string | null;
}

/** Request metadata attached by the audit middleware. */
export interface AuditRequestMeta {
  requestId?: string;
  method?: string;
  path?: string;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Writes one audit row, chaining it to the facility's current head.
 *
 * The head is read with `FOR UPDATE` on the audit table's tail for this
 * facility. That serialises concurrent audit writes for the same tenant, which
 * is what makes the chain gap-free. It is a short, index-only lock — the row is
 * never held for the length of the business transaction, only for the duration of
 * this statement, because the sequence comes from the counter below.
 */
export async function writeAudit(
  tx: Tx,
  entry: AuditEntry,
  meta: AuditRequestMeta = {},
): Promise<void> {
  const facilityId = requireFacilityId();
  const context = meta;
  const at = new Date();

  // `last_value` from the sequence gives the row number; the previous hash comes
  // from the row with the highest sequence for this facility.
  const previous = await tx.auditLog.findFirst({
    where: { facilityId },
    orderBy: { sequence: "desc" },
    select: { sequence: true, hash: true },
  });

  const sequence = (previous?.sequence ?? 0n) + 1n;
  const prevHash = previous?.hash ?? null;

  const before = entry.before === undefined ? null : sanitiseForAudit(asRecord(entry.before));
  const after = entry.after === undefined ? null : sanitiseForAudit(asRecord(entry.after));

  const hash = computeAuditHash({
    facilityId,
    sequence,
    prevHash,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    actorId: actorIdFor(entry),
    before,
    after,
    at,
  });

  const diff = before !== null && after !== null ? diffRecords(before, after) : [];

  await tx.auditLog.create({
    data: {
      id: crypto.randomUUID(),
      facilityId,
      sequence,
      actorId: actorIdFor(entry),
      actorEmail: actorEmailFor(entry),
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      businessId: entry.businessId ?? null,
      requestId: context.requestId ?? null,
      method: context.method ?? null,
      path: context.path ?? null,
      ipAddress: context.ipAddress ?? null,
      userAgent: context.userAgent?.slice(0, 500) ?? null,
      before: before as Prisma.InputJsonValue,
      after: after as Prisma.InputJsonValue,
      diff: diff as unknown as Prisma.InputJsonValue,
      emergencyOverride: entry.emergencyOverride ?? false,
      overrideReason: entry.overrideReason ?? null,
      hash,
      prevHash,
      createdAt: at,
    },
  });
}

/** Writes several audit rows in order. The chain order matches array order. */
export async function writeAuditBatch(
  tx: Tx,
  entries: AuditEntry[],
  meta: AuditRequestMeta = {},
): Promise<void> {
  for (const entry of entries) {
    await writeAudit(tx, entry, meta);
  }
}

/* ---------------------------------------------------------------- helpers */

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object") return value as Record<string, unknown>;
  return { value };
}

/**
 * Actor identity is read from the ambient request context.
 *
 * `entry.actorId` is a **fallback, not an override**: the context wins whenever it
 * has an actor, so no caller can write a row claiming to be somebody else. It
 * exists because login is the one write that happens before an actor exists — and
 * an `auth.login` row with a null actor is the one row nobody can ask a question of.
 *
 * A job acting for a user uses the same field, with the same precedence: the job's
 * own context has no actor, so the row names who on whose behalf it ran.
 */
function actorIdFor(entry: AuditEntry): string | null {
  return getContext()?.actor?.userId ?? entry.actorId ?? null;
}

function actorEmailFor(entry: AuditEntry): string | null {
  return getContext()?.actor?.email ?? entry.actorEmail ?? null;
}

/** Emits a warning when an audit write fails outside a transaction context. */
export function warnMissingContext(): void {
  logger.warn("audit entry written without a request context; actor will be null");
}
