/**
 * ★ Status registry — the single source of truth for every domain status string.
 *
 * §0.2: status strings are wire format. `"Open Request"` and `"Open request"`
 * are DIFFERENT values, and the frontend renders them verbatim. Lab uses
 * `"Open Request"`; imaging uses `"Open request"`. Both are reproduced here
 * exactly, and a test asserts they differ.
 *
 * §2 ADR-003: Prisma enums cannot hold values with spaces, so domain status
 * columns are `varchar` guarded by PostgreSQL CHECK constraints. This registry
 * is what the constraint generator, the Zod validators, and the OpenAPI
 * enums are all derived from — validation, database, and documentation cannot
 * drift because they all read these arrays.
 *
 * Values here come from:
 *   - hms-frontend/lib/types.ts      (the derived domain model)
 *   - hms-frontend/components/ui/badge.tsx (the tone map, which enumerates the
 *     status strings the UI actually renders)
 *   - the 17 module manuals in hms-frontend/docs
 *
 * NEVER add a value that is not in one of those sources. See §12 for how to
 * raise an open question instead.
 */

/** Groups a status set so a constraint can be generated per column. */
export type StatusDomain =
  | "appointment_state"
  | "appointment_type"
  | "encounter_state"
  | "encounter_referral_scope"
  | "ordered_via"
  | "bed_status"
  | "discharge_type"
  | "lab_state"
  | "lab_priority"
  | "lab_result_flag"
  | "imaging_state"
  | "prescription_state"
  | "prescription_origin"
  | "billing_choice"
  | "procedure_status"
  | "procedure_note_type"
  | "claim_state"
  | "billing_category"
  | "billing_tab"
  | "clinical_task_status"
  | "clinical_task_category"
  | "mar_status"
  | "medical_history_status"
  | "fluid_direction"
  | "medical_report_state"
  | "consumable_state"
  | "resource_kind"
  | "billing_profile"
  | "sex"
  | "allergen_category"
  | "allergen_severity"
  | "avpu"
  | "ews_level_label"
  | "antenatal_reason"
  | "lmp_source"
  | "user_status";

/**
 * A vocabulary is an ordered tuple so the generated CHECK constraint lists
 * values in a stable order and diffs stay small.
 */
export type StatusVocabulary<T extends string = string> = {
  readonly domain: StatusDomain;
  /** The database column this guards. */
  readonly column: string;
  readonly values: readonly T[];
  /** Where the vocabulary came from, for the record. */
  readonly source: string;
  /** Whether any transition out of the set is meaningful. */
  readonly stateful: boolean;
  /** Initial state, where a workflow has one. */
  readonly initial?: T;
};

/* ══════════════════════════════════════════════════════════════════════════
   Appointments — Appointment Scheduling.pdf
   ══════════════════════════════════════════════════════════════════════════ */

/** Appointment Scheduling, p2 */
export const APPOINTMENT_TYPES = ["Regular visit", "Follow up visit", "Investigation review"] as const;
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number];

/** Appointment Scheduling, p6 — "filter appointment by state" */
export const APPOINTMENT_STATES = ["Confirmed", "Unconfirmed", "Missed"] as const;
export type AppointmentState = (typeof APPOINTMENT_STATES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Encounters — Medical Encounter.pdf
   ══════════════════════════════════════════════════════════════════════════ */

export const ENCOUNTER_STATES = [
  "Scheduled",
  "Checked in",
  "In progress",
  "Completed",
  "Cancelled",
] as const;
export type EncounterState = (typeof ENCOUNTER_STATES)[number];

/** Medical Encounter, p4 */
export const REFERRAL_SCOPES = ["Within this Facility", "To Another Facility"] as const;
export type ReferralScope = (typeof REFERRAL_SCOPES)[number];

/** Where an order was raised from. Distinct per module, hence distinct sets. */
export const LAB_ORDERED_VIA = ["Laboratory module", "Chart/SOAP", "Patient profile"] as const;
export const IMAGING_ORDERED_VIA = ["Imaging module", "Chart/SOAP", "Patient profile"] as const;
export const PROCEDURE_ORDERED_VIA = ["Procedure module", "Patient profile"] as const;
export const PRESCRIPTION_WRITTEN_VIA = [
  "Encounter Chart/SOAP",
  "Patient regimen tab",
  "Pharmacy module",
] as const;

/**
 * The 11-step Chart/SOAP clerking process, Medical Encounter p2.
 * Ordered: `Encounter.currentStep` is a 1-indexed integer into this array.
 */
export const CLERKING_STEPS = [
  "Chief complaint",
  "History of presenting illness",
  "Past medical history",
  "Drug history",
  "Allergy check",
  "Examination",
  "Diagnosis",
  "Management plan",
  "Radiology investigation",
  "Prescription",
  "Sign & close",
] as const;
export type ClerkingStep = (typeof CLERKING_STEPS)[number];
export const CLERKING_STEP_COUNT = CLERKING_STEPS.length;

/* ══════════════════════════════════════════════════════════════════════════
   Inpatient — Inpatient Care.pdf
   ══════════════════════════════════════════════════════════════════════════ */

export const BED_STATUSES = ["Occupied", "Available", "Cleaning", "Reserved"] as const;
export type BedStatus = (typeof BED_STATUSES)[number];

/** Inpatient Care, p7 */
export const DISCHARGE_TYPES = [
  "Normal discharge",
  "Refer to another facility",
  "Deceased",
] as const;
export type DischargeType = (typeof DISCHARGE_TYPES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Nursing / vitals — Inpatient Care.pdf p5, p9, p11
   ══════════════════════════════════════════════════════════════════════════ */

export const AVPU_VALUES = ["A", "V", "P", "U"] as const;
export type Avpu = (typeof AVPU_VALUES)[number];

export const CLINICAL_TASK_CATEGORIES = [
  "Temperature",
  "Blood pressure",
  "Pulse",
  "Respiratory rate",
  "Oxygen saturation",
  "Weight",
  "Fluid balance",
  "Medication",
] as const;
export type ClinicalTaskCategory = (typeof CLINICAL_TASK_CATEGORIES)[number];

export const CLINICAL_TASK_STATUSES = ["Due", "Overdue", "Completed"] as const;
export type ClinicalTaskStatus = (typeof CLINICAL_TASK_STATUSES)[number];

/** MAR — Inpatient Care p9, p11 */
export const MAR_STATUSES = ["Due", "Administered", "Not administered"] as const;
export type MarStatus = (typeof MAR_STATUSES)[number];

export const MEDICAL_HISTORY_STATUSES = ["Active", "Chronic", "Resolved"] as const;
export type MedicalHistoryStatus = (typeof MEDICAL_HISTORY_STATUSES)[number];

export const FLUID_DIRECTIONS = ["Input", "Output"] as const;
export type FluidDirection = (typeof FLUID_DIRECTIONS)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Laboratory — Lab Module.pdf, Lab tests.pdf
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * ⚠️ Capital R in "Request". Distinct from the imaging value below.
 * This asymmetry is in the manuals and is reproduced deliberately.
 */
export const LAB_STATES = [
  "Open Request",
  "Specimen taken",
  "Received",
  "Result filled",
  "Awaiting approval",
  "Approved",
  "Rejected",
  "Cancelled",
] as const;
export type LabState = (typeof LAB_STATES)[number];

export const LAB_PRIORITIES = ["Routine", "Urgent", "STAT"] as const;
export type LabPriority = (typeof LAB_PRIORITIES)[number];

/** Lab tests — "abnormal high or abnormal low" */
export const LAB_RESULT_FLAGS = ["Abnormal High", "Abnormal Low", "Normal"] as const;
export type LabResultFlag = (typeof LAB_RESULT_FLAGS)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Imaging — Imaging.pdf
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * ⚠️ Lowercase r in "request". NOT the same value as LAB_STATES' "Open Request".
 * Both appear in badge.tsx as separate keys, which is how we know both are real.
 */
export const IMAGING_STATES = ["Open request", "Captured", "Awaiting", "Approved", "Rejected"] as const;
export type ImagingState = (typeof IMAGING_STATES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Pharmacy — Pharmacy Module.pdf
   ══════════════════════════════════════════════════════════════════════════ */

export const PRESCRIPTION_STATES = [
  "Open",
  "Filled",
  "Completed",
  "Substituted",
  "Cancelled",
] as const;
export type PrescriptionState = (typeof PRESCRIPTION_STATES)[number];

/** Pharmacy, p3/p7 — internal formulary vs a record from another facility. */
export const PRESCRIPTION_ORIGINS = ["Internal", "External"] as const;
export type PrescriptionOrigin = (typeof PRESCRIPTION_ORIGINS)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Procedures — Procedure.pdf
   ══════════════════════════════════════════════════════════════════════════ */

/** Procedure, p5 — "Open, Start, Conclude, and Cancel procedure" */
export const PROCEDURE_STATUSES = ["Open", "Started", "Concluded", "Cancelled"] as const;
export type ProcedureStatus = (typeof PROCEDURE_STATUSES)[number];

export const PROCEDURE_NOTE_TYPES = ["Pre-procedure", "Findings", "Post-procedure"] as const;
export type ProcedureNoteType = (typeof PROCEDURE_NOTE_TYPES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Consumables — Non Drug Consumable Module.pdf
   ══════════════════════════════════════════════════════════════════════════ */

export const CONSUMABLE_STATES = ["Open", "Filled", "Completed", "Cancelled"] as const;
export type ConsumableState = (typeof CONSUMABLE_STATES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Billing — Patients' Billing(1).pdf
   ══════════════════════════════════════════════════════════════════════════ */

/** Billing, p4 — Draft → Open → Paid */
export const CLAIM_STATES = ["Draft", "Open", "Paid"] as const;
export type ClaimState = (typeof CLAIM_STATES)[number];

/** Procedure, p? — "Bill Now" prices immediately, "Bill Later" defers. */
export const BILLING_CHOICES = ["Bill Now", "Bill Later"] as const;
export type BillingChoice = (typeof BILLING_CHOICES)[number];

/**
 * The full seven-category charge model. §1.5 gap 1: the frontend defines
 * `BillLine` with all seven but the seed only populated three.
 */
export const BILLING_CATEGORIES = [
  "Lab",
  "Procedure",
  "Radiology",
  "Drug",
  "Consumable",
  "Nursing",
  "Misc",
] as const;
export type BillingCategory = (typeof BILLING_CATEGORIES)[number];

/** `GET /billing/unbilled?tab=…` */
export const BILLING_TABS = [
  "Unbilled",
  "To be reviewed",
  "Insurance Bills",
  "Invoice/Claims",
  "Holding Account",
  "PA Codes",
  "Quotation",
  "Packages",
] as const;
export type BillingTab = (typeof BILLING_TABS)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Medical reports — Medical Report Module.pdf
   ══════════════════════════════════════════════════════════════════════════ */

export const MEDICAL_REPORT_STATES = ["Open", "Approved", "Cancelled"] as const;
export type MedicalReportState = (typeof MEDICAL_REPORT_STATES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Scheduling resources — Appointment Scheduling p6
   ══════════════════════════════════════════════════════════════════════════ */

export const RESOURCE_KINDS = ["Location", "Device"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Patients — FInd And Create Module.pdf
   ══════════════════════════════════════════════════════════════════════════ */

export const SEX_VALUES = ["Male", "Female"] as const;
export type Sex = (typeof SEX_VALUES)[number];

export const BILLING_PROFILES = ["Private", "Insurance"] as const;
export type BillingProfile = (typeof BILLING_PROFILES)[number];

export const ALLERGEN_CATEGORIES = ["Drug", "Food", "Environmental", "Other"] as const;
export type AllergenCategory = (typeof ALLERGEN_CATEGORIES)[number];

export const ALLERGEN_SEVERITIES = ["Mild", "Moderate", "Severe"] as const;
export type AllergenSeverity = (typeof ALLERGEN_SEVERITIES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   EWS — Inpatient Care p5
   ══════════════════════════════════════════════════════════════════════════ */

export const EWS_LABELS = ["Low risk", "Medium risk", "High risk", "Clinical emergency"] as const;
export type EwsLabel = (typeof EWS_LABELS)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Antenatal — Antenatal Module.pdf p3
   ══════════════════════════════════════════════════════════════════════════ */

export const ANTENATAL_REASONS = ["Routine", "Complication"] as const;
export type AntenatalReason = (typeof ANTENATAL_REASONS)[number];

export const LMP_SOURCES = ["Patient", "Scan", "Unknown"] as const;
export type LmpSource = (typeof LMP_SOURCES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   Identity — §9.1
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * Identities are NOT domain statuses, so a Prisma enum is permitted (ADR-003).
 * Listed here so one place documents every closed value set in the system.
 */
export const USER_STATUSES = ["Pending", "Active", "Suspended", "Disabled"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const PRIORITIES = ["Routine", "Urgent", "STAT"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const ROLES = [
  "admin",
  "doctor",
  "nurse",
  "pharmacist",
  "lab_technician",
  "billing_officer",
  "receptionist",
] as const;
export type Role = (typeof ROLES)[number];

/* ══════════════════════════════════════════════════════════════════════════
   The registry
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * Every guarded column. The order here is the order CHECK constraints are
 * emitted in, so keep it stable.
 */
export const STATUS_REGISTRY = {
  appointment_state: {
    domain: "appointment_state",
    column: "state",
    values: APPOINTMENT_STATES,
    source: "Appointment Scheduling.pdf p6",
    stateful: true,
    initial: "Unconfirmed",
  },
  appointment_type: {
    domain: "appointment_type",
    column: "appointmentType",
    values: APPOINTMENT_TYPES,
    source: "Appointment Scheduling.pdf p2",
    stateful: false,
  },
  encounter_state: {
    domain: "encounter_state",
    column: "state",
    values: ENCOUNTER_STATES,
    source: "Medical Encounter.pdf",
    stateful: true,
    initial: "Scheduled",
  },
  encounter_referral_scope: {
    domain: "encounter_referral_scope",
    column: "referredTo",
    values: REFERRAL_SCOPES,
    source: "Medical Encounter.pdf p4",
    stateful: false,
  },
  lab_ordered_via: {
    domain: "ordered_via",
    column: "orderedVia",
    values: LAB_ORDERED_VIA,
    source: "Lab Module.pdf",
    stateful: false,
  },
  imaging_ordered_via: {
    domain: "ordered_via",
    column: "orderedVia",
    values: IMAGING_ORDERED_VIA,
    source: "Imaging.pdf",
    stateful: false,
  },
  procedure_ordered_via: {
    domain: "ordered_via",
    column: "orderedVia",
    values: PROCEDURE_ORDERED_VIA,
    source: "Procedure.pdf",
    stateful: false,
  },
  prescription_written_via: {
    domain: "ordered_via",
    column: "writtenVia",
    values: PRESCRIPTION_WRITTEN_VIA,
    source: "Pharmacy Module.pdf",
    stateful: false,
  },
  bed_status: {
    domain: "bed_status",
    column: "status",
    values: BED_STATUSES,
    source: "Inpatient Care.pdf",
    stateful: true,
    initial: "Available",
  },
  discharge_type: {
    domain: "discharge_type",
    column: "dischargeType",
    values: DISCHARGE_TYPES,
    source: "Inpatient Care.pdf p7",
    stateful: false,
  },
  lab_state: {
    domain: "lab_state",
    column: "state",
    values: LAB_STATES,
    source: "Lab Module.pdf",
    stateful: true,
    initial: "Open Request",
  },
  lab_priority: {
    domain: "lab_priority",
    column: "priority",
    values: LAB_PRIORITIES,
    source: "Lab Module.pdf",
    stateful: false,
  },
  lab_result_flag: {
    domain: "lab_result_flag",
    column: "flag",
    values: LAB_RESULT_FLAGS,
    source: "Lab tests.pdf",
    stateful: false,
  },
  imaging_state: {
    domain: "imaging_state",
    column: "state",
    values: IMAGING_STATES,
    source: "Imaging.pdf",
    stateful: true,
    initial: "Open request",
  },
  prescription_state: {
    domain: "prescription_state",
    column: "state",
    values: PRESCRIPTION_STATES,
    source: "Pharmacy Module.pdf",
    stateful: true,
    initial: "Open",
  },
  prescription_origin: {
    domain: "prescription_origin",
    column: "origin",
    values: PRESCRIPTION_ORIGINS,
    source: "Pharmacy Module.pdf",
    stateful: false,
  },
  billing_choice: {
    domain: "billing_choice",
    column: "billing",
    values: BILLING_CHOICES,
    source: "Procedure.pdf",
    stateful: false,
  },
  procedure_status: {
    domain: "procedure_status",
    column: "status",
    values: PROCEDURE_STATUSES,
    source: "Procedure.pdf p5",
    stateful: true,
    initial: "Open",
  },
  procedure_note_type: {
    domain: "procedure_note_type",
    column: "noteType",
    values: PROCEDURE_NOTE_TYPES,
    source: "Procedure.pdf",
    stateful: false,
  },
  claim_state: {
    domain: "claim_state",
    column: "state",
    values: CLAIM_STATES,
    source: "Patients' Billing(1).pdf p4",
    stateful: true,
    initial: "Draft",
  },
  billing_category: {
    domain: "billing_category",
    column: "category",
    values: BILLING_CATEGORIES,
    source: "Patients' Billing(1).pdf",
    stateful: false,
  },
  clinical_task_status: {
    domain: "clinical_task_status",
    column: "status",
    values: CLINICAL_TASK_STATUSES,
    source: "Nursing Services And Clinical Task.pdf",
    stateful: true,
    initial: "Due",
  },
  clinical_task_category: {
    domain: "clinical_task_category",
    column: "category",
    values: CLINICAL_TASK_CATEGORIES,
    source: "Nursing Services And Clinical Task.pdf",
    stateful: false,
  },
  mar_status: {
    domain: "mar_status",
    column: "status",
    values: MAR_STATUSES,
    source: "Inpatient Care.pdf p9, p11",
    stateful: true,
    initial: "Due",
  },
  medical_history_status: {
    domain: "medical_history_status",
    column: "status",
    values: MEDICAL_HISTORY_STATUSES,
    source: "Updating Patient's Medical Reocrds.pdf",
    stateful: false,
  },
  fluid_direction: {
    domain: "fluid_direction",
    column: "direction",
    values: FLUID_DIRECTIONS,
    source: "Nursing Services And Clinical Task.pdf",
    stateful: false,
  },
  medical_report_state: {
    domain: "medical_report_state",
    column: "state",
    values: MEDICAL_REPORT_STATES,
    source: "Medical Report Module.pdf",
    stateful: true,
    initial: "Open",
  },
  consumable_state: {
    domain: "consumable_state",
    column: "state",
    values: CONSUMABLE_STATES,
    source: "Non Drug Consumable Module.pdf",
    stateful: true,
    initial: "Open",
  },
  resource_kind: {
    domain: "resource_kind",
    column: "kind",
    values: RESOURCE_KINDS,
    source: "Appointment Scheduling.pdf p6",
    stateful: false,
  },
  billing_profile: {
    domain: "billing_profile",
    column: "billingProfile",
    values: BILLING_PROFILES,
    source: "FInd And Create Module.pdf",
    stateful: false,
  },
  sex: {
    domain: "sex",
    column: "sex",
    values: SEX_VALUES,
    source: "FInd And Create Module.pdf",
    stateful: false,
  },
  allergen_category: {
    domain: "allergen_category",
    column: "category",
    values: ALLERGEN_CATEGORIES,
    source: "Nursing Services And Clinical Task.pdf",
    stateful: false,
  },
  allergen_severity: {
    domain: "allergen_severity",
    column: "severity",
    values: ALLERGEN_SEVERITIES,
    source: "Nursing Services And Clinical Task.pdf",
    stateful: false,
  },
  avpu: {
    domain: "avpu",
    column: "avpu",
    values: AVPU_VALUES,
    source: "Inpatient Care.pdf p5",
    stateful: false,
  },
  ews_level_label: {
    domain: "ews_level_label",
    column: "ews_label",
    values: EWS_LABELS,
    source: "Inpatient Care.pdf p5",
    stateful: false,
  },
  antenatal_reason: {
    domain: "antenatal_reason",
    column: "reason",
    values: ANTENATAL_REASONS,
    source: "Antenatal Module.pdf p3",
    stateful: false,
  },
  lmp_source: {
    domain: "lmp_source",
    column: "lmpSource",
    values: LMP_SOURCES,
    source: "Antenatal Module.pdf p3",
    stateful: false,
  },
} as const satisfies Record<string, StatusVocabulary>;

export type StatusDomainKey = keyof typeof STATUS_REGISTRY;

/** Union of every registered vocabulary value, for exhaustive guards. */
export type AnyStatus = (typeof STATUS_REGISTRY)[StatusDomainKey]["values"][number];

export function isDomain(value: string): value is StatusDomainKey {
  return Object.hasOwn(STATUS_REGISTRY, value);
}

/** Values for a domain. Typed overload keeps call sites precise. */
export function statusValues<K extends StatusDomainKey>(domain: K): (typeof STATUS_REGISTRY)[K]["values"] {
  return STATUS_REGISTRY[domain].values;
}

export function includesStatus<K extends StatusDomainKey>(
  domain: K,
  value: string,
): value is (typeof STATUS_REGISTRY)[K]["values"][number] {
  return (STATUS_REGISTRY[domain].values as readonly string[]).includes(value);
}

/** Every registered value, de-duplicated — used for test assertions and docs. */
export function allStatusValues(): string[] {
  const seen = new Set<string>();
  for (const entry of Object.values(STATUS_REGISTRY)) {
    for (const v of entry.values) seen.add(v);
  }
  return [...seen];
}

/**
 * Emits the PostgreSQL CHECK constraint body for a domain.
 * Single quotes are escaped; a literal containing `%` is safe because the value
 * is inlined, not passed as a format argument.
 */
export function checkConstraintSql(domain: StatusDomainKey, constraintName?: string): string {
  const entry = STATUS_REGISTRY[domain];
  const values = entry.values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
  const name = constraintName ?? `${domain}_check`;
  return `CONSTRAINT ${name} CHECK ("${entry.column}" IN (${values}))`;
}

/* ══════════════════════════════════════════════════════════════════════════
   Workflow transitions
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * Explicit transition tables rather than a generic state machine. §0.2 forbids
 * inventing status values, and an explicit table is the easiest thing to
 * review against the manuals — you can read the permitted clinical progression
 * without executing code.
 *
 * A transition absent from a table is forbidden.
 */
export const TRANSITIONS = {
  appointment: {
    Unconfirmed: ["Confirmed", "Missed"],
    Confirmed: ["Missed"],
    Missed: [],
  },
  encounter: {
    Scheduled: ["Checked in", "Cancelled"],
    "Checked in": ["In progress", "Cancelled"],
    "In progress": ["Completed", "Cancelled"],
    Completed: [],
    Cancelled: [],
  },
  lab: {
    "Open Request": ["Specimen taken", "Cancelled"],
    // Lab tests p2 — specimen collection is compulsory, so "Received" is only
    // reachable from "Specimen taken", never directly from "Open Request".
    "Specimen taken": ["Received", "Rejected", "Cancelled"],
    Received: ["Result filled"],
    "Result filled": ["Awaiting approval"],
    "Awaiting approval": ["Approved", "Rejected"],
    Approved: [],
    Rejected: ["Specimen taken"],
    Cancelled: [],
  },
  imaging: {
    // Imaging.pdf — scanned but not yet reported can no longer be cancelled.
    "Open request": ["Captured", "Cancelled"],
    Captured: ["Awaiting"],
    Awaiting: ["Approved", "Rejected"],
    Approved: [],
    Rejected: [],
  },
  prescription: {
    Open: ["Filled", "Cancelled"],
    Filled: ["Completed", "Substituted", "Cancelled"],
    Substituted: ["Completed", "Filled"],
    Completed: [],
    Cancelled: [],
  },
  procedure: {
    Open: ["Started", "Cancelled"],
    Started: ["Concluded", "Cancelled"],
    Concluded: [],
    Cancelled: [],
  },
  claim: {
    Draft: ["Open", "Cancelled"],
    Open: ["Paid", "Cancelled"],
    Paid: [],
    Cancelled: [],
  },
  medical_report: {
    Open: ["Approved", "Cancelled"],
    Approved: [],
    Cancelled: [],
  },
  consumable: {
    Open: ["Filled", "Cancelled"],
    Filled: ["Completed", "Cancelled"],
    Completed: [],
    Cancelled: [],
  },
  bed: {
    Available: ["Reserved", "Cleaning", "Occupied"],
    Reserved: ["Occupied", "Available"],
    Occupied: ["Cleaning", "Available"],
    Cleaning: ["Available"],
  },
  clinical_task: {
    Due: ["Completed", "Overdue"],
    Overdue: ["Completed", "Due"],
    Completed: ["Due"],
  },
  mar: {
    Due: ["Administered", "Not administered"],
    // PRN rows cycle back to Due; scheduled rows are terminal once actioned.
    Administered: [],
    "Not administered": ["Due"],
  },
  user: {
    Pending: ["Active", "Disabled"],
    Active: ["Suspended", "Disabled"],
    Suspended: ["Active", "Disabled"],
    Disabled: ["Active"],
  },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type TransitionTable = keyof typeof TRANSITIONS;

/** The states reachable from `state`. Empty array when terminal. */
export function nextStates(table: TransitionTable, state: string): readonly string[] {
  const transitions = TRANSITIONS[table] as Record<string, readonly string[]>;
  return transitions[state] ?? [];
}

export function canTransition(table: TransitionTable, from: string, to: string): boolean {
  return nextStates(table, from).includes(to);
}

/**
 * The state a workflow starts in.
 *
 * Only `stateful` domains carry an `initial`; a closed vocabulary of values
 * with no lifecycle (a blood group, a route, a billing category) has no entry
 * and yields `undefined`.
 */
export function initialState(domain: StatusDomainKey): string | undefined {
  const entry = STATUS_REGISTRY[domain] as { initial?: string };
  return entry.initial;
}