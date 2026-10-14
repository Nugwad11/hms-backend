/**
 * ★ Domain → (table, column) map for the generated CHECK constraints.
 *
 * `status-registry.ts` knows *which values* each column may hold, but a CHECK
 * constraint needs a table too, and several column names are shared by many
 * tables. This file is where that second half is written down, deliberately and
 * per-domain rather than per-column-name.
 *
 * ⚠️ THE TRAP THIS FILE EXISTS TO AVOID
 *
 * Six of the columns below are named `state`, `status`, `category`, `kind`,
 * `severity` or `reason` but are NOT vocabularies. A script that constrains
 * "every column called `state`" would corrupt real data:
 *
 *   • `facilities.state` and `patients.state` are the GEOGRAPHIC state in an
 *     address — they sit between `city` and `country`. Constraining them to
 *     `EncounterState` would reject "Lagos".
 *   • `notifications.severity`, `external_referral_imports.status` and
 *     `referral_import_batches.status` are backend workflow markers with no
 *     documented vocabulary, so they are left unset and unconstrained.
 *   • `blood_group`, `attachments.category`, `procedure_requests.category`,
 *     `procedure_types.category`, `lab_tests.method`, `drug_stock_moves.reason`,
 *     `write_offs.reason` and `payments.method` are free text by contract.
 *
 * Every entry below is (table, column) written out by hand, so a new table that
 * reuses a vocabulary-neutral column name can never be swept up by accident.
 * `status-constraints.test.ts` asserts this map against `schema.prisma`, so a
 * rename that invalidates an entry fails the gate.
 *
 * Generated SQL lives in `prisma/migrations/0002_status_checks/migration.sql`
 * and is emitted by `scripts/generate-migration-sql.ts`.
 */

import { STATUS_REGISTRY, type StatusDomainKey } from "./status-registry.js";

/** One guarded column. `table` is the Prisma `@@map` name. */
export type ConstraintTarget = {
  readonly table: string;
  readonly column: string;
};

/**
 * Every registry domain, mapped to the columns it guards.
 *
 * Order is the order constraints are emitted in — keep it stable so the
 * generated migration diffs cleanly.
 */
export const STATUS_CONSTRAINTS = {
  // ── Scheduling ────────────────────────────────────────────────────────────
  appointment_state: [{ table: "appointments", column: "state" }],
  appointment_type: [{ table: "appointments", column: "appointmentType" }],

  // ── Encounters ────────────────────────────────────────────────────────────
  encounter_state: [{ table: "encounters", column: "state" }],
  encounter_referral_scope: [{ table: "encounters", column: "referredTo" }],

  // ── Inpatient ─────────────────────────────────────────────────────────────
  bed_status: [{ table: "beds", column: "status" }],
  discharge_type: [{ table: "admissions", column: "dischargeType" }],

  // ── Nursing ───────────────────────────────────────────────────────────────
  /** The EWS band is deliberately absent — ADR-013, derived on read. */
  clinical_task_status: [{ table: "clinical_tasks", column: "status" }],
  clinical_task_category: [{ table: "clinical_tasks", column: "category" }],
  mar_status: [{ table: "mar_entries", column: "status" }],
  medical_history_status: [{ table: "medical_history_entries", column: "status" }],
  fluid_direction: [{ table: "fluid_entries", column: "direction" }],
  avpu: [{ table: "vital_readings", column: "avpu" }],

  // ── Laboratory ────────────────────────────────────────────────────────────
  lab_state: [{ table: "lab_requests", column: "state" }],
  /** Three different vocabularies share the column name `ordered_via`. */
  lab_ordered_via: [{ table: "lab_requests", column: "orderedVia" }],
  lab_priority: [{ table: "lab_requests", column: "priority" }],
  lab_result_flag: [{ table: "lab_results", column: "flag" }],

  // ── Imaging ───────────────────────────────────────────────────────────────
  imaging_state: [{ table: "imaging_requests", column: "state" }],
  imaging_ordered_via: [{ table: "imaging_requests", column: "orderedVia" }],

  // ── Pharmacy ──────────────────────────────────────────────────────────────
  prescription_state: [{ table: "prescriptions", column: "state" }],
  prescription_written_via: [{ table: "prescriptions", column: "writtenVia" }],
  prescription_origin: [{ table: "prescriptions", column: "origin" }],

  // ── Procedures ────────────────────────────────────────────────────────────
  procedure_status: [{ table: "procedure_requests", column: "status" }],
  procedure_ordered_via: [{ table: "procedure_requests", column: "orderedVia" }],
  procedure_note_type: [{ table: "procedure_notes", column: "noteType" }],
  billing_choice: [{ table: "procedure_requests", column: "billing" }],

  // ── Consumables ───────────────────────────────────────────────────────────
  consumable_state: [{ table: "consumable_requests", column: "state" }],

  // ── Billing ───────────────────────────────────────────────────────────────
  claim_state: [{ table: "claims", column: "state" }],
  billing_category: [
    { table: "bill_lines", column: "category" },
    { table: "fee_items", column: "category" },
  ],
  /**
   * Guarded on both tables: `patients.billing_profile` is the value the patient
   * registered with, `invoices.billing_profile` is the snapshot taken when the
   * invoice was raised. Both draw on the same two-word vocabulary.
   */
  billing_profile: [
    { table: "patients", column: "billingProfile" },
    { table: "invoices", column: "billingProfile" },
  ],

  // ── Medical reports ───────────────────────────────────────────────────────
  medical_report_state: [{ table: "medical_reports", column: "state" }],

  // ── Scheduling resources ──────────────────────────────────────────────────
  /** `clinics.kind` was removed — see the schema comment on `Clinic`. */
  resource_kind: [{ table: "resources", column: "kind" }],

  // ── Patients ──────────────────────────────────────────────────────────────
  /** `patients.state` is the geographic address state and is NOT constrained. */
  sex: [{ table: "patients", column: "sex" }],
  allergen_category: [{ table: "allergens", column: "category" }],
  allergen_severity: [{ table: "allergens", column: "severity" }],

  // ── Antenatal ─────────────────────────────────────────────────────────────
  antenatal_reason: [{ table: "antenatal_enrollments", column: "reason" }],
  lmp_source: [{ table: "antenatal_enrollments", column: "lmpSource" }],
} as const satisfies Record<string, readonly ConstraintTarget[]>;

/** Registry keys that are mapped above. */
export type ConstrainedDomainKey = keyof typeof STATUS_CONSTRAINTS;

/**
 * Registry domains that intentionally have no CHECK constraint, with the reason.
 *
 * `unconstrainedDomainKeys()` cross-checks this against the registry, so adding
 * a vocabulary without deciding where it lands — or why it is exempt — fails the
 * test suite instead of silently shipping an unconstrained column.
 */
export const UNCONSTRAINED_DOMAINS = {
  ews_level_label:
    "ADR-013 — the EWS band is derived from vitals on read and never persisted, " +
    "so there is no column to constrain. Persisting it would let a stale score " +
    "outlive the readings it came from (Bed.ewsScore must not exist either).",
} as const satisfies Partial<Record<StatusDomainKey, string>>;

/** Registry domains with no constraint, each with its documented reason. */
export function unconstrainedDomainKeys(): StatusDomainKey[] {
  const mapped = new Set(Object.keys(STATUS_CONSTRAINTS));
  return (Object.keys(STATUS_REGISTRY) as StatusDomainKey[]).filter((d) => !mapped.has(d));
}

/** The reason a domain is exempt, or `undefined` if it is constrained. */
export function unconstrainedReason(domain: StatusDomainKey): string | undefined {
  return (UNCONSTRAINED_DOMAINS as Partial<Record<StatusDomainKey, string>>)[domain];
}

/**
 * Deterministic constraint name. PostgreSQL scopes CHECK constraint names to
 * the table, but a `table_column` form keeps `pg_constraint` readable when a
 * row is inspected from `information_schema` without the table name.
 *
 * Kept well under PostgreSQL's 63-byte identifier limit — the longest is
 * `ck_medical_history_entries_status`.
 */
export function constraintName(target: ConstraintTarget): string {
  return `ck_${target.table}_${target.column}`;
}

/** Renders the `ALTER TABLE … ADD CONSTRAINT` statement for one target. */
export function renderCheckConstraint(domain: StatusDomainKey, target: ConstraintTarget): string {
  const values = STATUS_REGISTRY[domain].values;
  const list = values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
  return (
    `ALTER TABLE "${target.table}" ` +
    `ADD CONSTRAINT "${constraintName(target)}" ` +
    `CHECK ("${target.column}" IN (${list}));`
  );
}

/**
 * Every guarded column as a flat list, in emission order.
 *
 * A `CHECK` evaluates to UNKNOWN for NULL, which PostgreSQL treats as passing —
 * so nullable columns are guarded correctly without a separate NOT NULL clause.
 * `admissions.discharge_type` and `encounters.referred_to` rely on this.
 */
export function constraintTargets(): { domain: StatusDomainKey; target: ConstraintTarget }[] {
  return Object.entries(STATUS_CONSTRAINTS).flatMap(([domain, targets]) =>
    targets.map((target) => ({ domain: domain as StatusDomainKey, target })),
  );
}

/** The constraint statements only, one per line. */
export function renderCheckConstraints(): string {
  return constraintTargets()
    .map(({ domain, target }) => renderCheckConstraint(domain, target))
    .join("\n");
}

/**
 * The block written into the migration: a provenance header, then the
 * statements. Regenerate with `npm run db:generate-sql` — never hand-edit it,
 * because `status-constraints.test.ts` fails if the checked-in file drifts.
 */
export function renderStatusConstraintBlock(): string {
  const domains = Object.keys(STATUS_CONSTRAINTS).length;
  const columns = constraintTargets().length;
  return [
    "-- GENERATED FILE — do not edit by hand.",
    "-- Source: src/shared/status-registry.ts (values) + status-constraints.ts (columns).",
    "-- Regenerate: npm run db:generate",
    `-- ${domains} vocabularies across ${columns} guarded columns.`,
    "--",
    "-- A CHECK evaluates to UNKNOWN for NULL and PostgreSQL treats that as",
    "-- passing, so nullable columns are guarded without a NOT NULL clause.",
    "",
    renderCheckConstraints(),
    "",
  ].join("\n");
}
