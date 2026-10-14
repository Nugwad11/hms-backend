/**
 * Cross-cutting constants.
 *
 * Values here are engineering defaults that no module should re-declare.
 * Business constants belong in the owning module or the status registry.
 */
import { env } from "./env.js";

/* ------------------------------------------------------------ pagination */

export const PAGINATION = {
  DEFAULT_PAGE_SIZE: env.API_DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE: env.API_MAX_PAGE_SIZE,
  /** ADR-006 — opaque cursor only. There is no offset pagination anywhere. */
  CURSOR_PARAM: "cursor",
  LIMIT_PARAM: "limit",
  /** Upper bound on a repeated filter value (`?status=a&status=b…`). */
  MAX_FILTER_VALUES: env.API_MAX_FILTER_VALUES,
} as const;

/* ---------------------------------------------------------- billing lines */

/**
 * The full seven-category charge model (§1.5 gap 1). The seed data only used
 * three of these; `BillLine` in the frontend contract defines all seven.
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

/** §1.2 `GET /api/v1/billing/unbilled?tab=…` */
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

/* ------------------------------------------------------- ID series (§1.6) */

/**
 * Business-identifier formats. `{YY}` two-digit year, `{MM}` two-digit month,
 * `{DD}` two-digit day, `{NN}` fixed-width zero-padded sequence, `{N}` variable
 * width zero-padded sequence.
 *
 * The registry stores a `pattern` per series so the imaging (`SC16/05/04/0003`)
 * and procedure (`RQ16/05/0112`) irregularities are data, not special cases.
 */
export interface IdSeries {
  /** Stable key used in code and audit records. */
  readonly key: string;
  /** Human label for documentation and error messages. */
  readonly label: string;
  /** Format string; see above. */
  readonly pattern: string;
  /** Whether the sequence restarts each period (year, month, day). */
  readonly period: "year" | "month" | "day" | "none";
  /** Digits in the trailing sequence. */
  readonly width: number;
}

export const ID_SERIES = {
  PATIENT: {
    key: "patient",
    label: "Patient EMR ID",
    pattern: "EMR/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  APPOINTMENT: {
    key: "appointment",
    label: "Appointment ID",
    pattern: "APT/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  ENCOUNTER: {
    key: "encounter",
    label: "Encounter ID",
    pattern: "ENC/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  ADMISSION: {
    key: "admission",
    label: "Admission ID",
    pattern: "ADM/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  LAB_REQUEST: {
    key: "lab_request",
    label: "Lab request ID",
    pattern: "LAB/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  // ⚠️ No slash after the prefix, and embeds the day (guide §1.6).
  IMAGING_REQUEST: {
    key: "imaging_request",
    label: "Imaging request ID",
    pattern: "SC{YY}/{MM}/{DD}/{NNNN}",
    period: "day",
    width: 4,
  },
  PRESCRIPTION: {
    key: "prescription",
    label: "Prescription ID",
    pattern: "RX/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  // ⚠️ No slash after the prefix, no day component.
  PROCEDURE: {
    key: "procedure",
    label: "Procedure request ID",
    pattern: "RQ{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  CLAIM: {
    key: "claim",
    label: "Claim ID",
    pattern: "CLM/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  PHYSIOTHERAPY: {
    key: "physiotherapy",
    label: "Physiotherapy registration ID",
    pattern: "PT/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  MEDICAL_REPORT: {
    key: "medical_report",
    label: "Medical report ID",
    pattern: "MR/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  FETAL_MONITORING: {
    key: "fetal_monitoring",
    label: "Fetal monitoring record ID",
    pattern: "FM/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
  CONSUMABLE: {
    key: "consumable",
    label: "Consumable request ID",
    pattern: "NDC/{YY}/{MM}/{NNNN}",
    period: "month",
    width: 4,
  },
} as const satisfies Record<string, IdSeries>;

export type IdSeriesKey = keyof typeof ID_SERIES;

/**
 * Pre-authorisation codes are not a plain series: the insurer code is variable
 * length and the numeric tail length is configurable (`BILLING_PA_CODE_LENGTH`).
 */
export const PA_CODE_PATTERN = "PA/{INSURER}/{NNNNNN}";
export const PA_CODE_LENGTH = env.BILLING_PA_CODE_LENGTH;

/* ---------------------------------------------------------------- RBAC */

/** ADR-005 — `<module>:<action>`. Roles are data, so the string set is fixed. */
export const PERMISSIONS = {
  /* admin */
  ADMIN_MANAGE_USERS: "admin:manage_users",
  ADMIN_MANAGE_ROLES: "admin:manage_roles",
  ADMIN_MANAGE_FACILITY: "admin:manage_facility",
  ADMIN_VIEW_AUDIT: "admin:view_audit",
  EMERGENCY_OVERRIDE: "emergency_override",

  /* patients */
  PATIENTS_READ: "patients:read",
  PATIENTS_READ_PHI: "patients:read_phi",
  PATIENTS_WRITE: "patients:write",
  PATIENTS_MERGE: "patients:merge",

  /* scheduling */
  SCHEDULING_READ: "scheduling:read",
  SCHEDULING_WRITE: "scheduling:write",

  /* encounters */
  ENCOUNTERS_READ: "encounters:read",
  ENCOUNTERS_WRITE: "encounters:write",
  ENCOUNTERS_SIGN: "encounters:sign",

  /* inpatient */
  INPATIENT_READ: "inpatient:read",
  INPATIENT_WRITE: "inpatient:write",
  INPATIENT_ADMIT: "inpatient:admit",
  INPATIENT_DISCHARGE: "inpatient:discharge",

  /* nursing */
  NURSING_READ: "nursing:read",
  NURSING_WRITE: "nursing:write",
  NURSING_ADMINISTER: "nursing:administer",

  /* laboratory */
  LAB_READ: "lab:read",
  LAB_WRITE: "lab:write",
  LAB_APPROVE: "lab:approve",

  /* imaging */
  IMAGING_READ: "imaging:read",
  IMAGING_WRITE: "imaging:write",
  IMAGING_APPROVE: "imaging:approve",

  /* pharmacy */
  PHARMACY_READ: "pharmacy:read",
  PHARMACY_WRITE: "pharmacy:write",
  PHARMACY_DISPENSE: "pharmacy:dispense",
  PHARMACY_MANAGE_STOCK: "pharmacy:manage_stock",

  /* procedures */
  PROCEDURES_READ: "procedures:read",
  PROCEDURES_WRITE: "procedures:write",

  /* consumables */
  CONSUMABLES_READ: "consumables:read",
  CONSUMABLES_WRITE: "consumables:write",

  /* billing */
  BILLING_READ: "billing:read",
  BILLING_WRITE: "billing:write",
  BILLING_WRITE_OFF: "billing:write_off",
  BILLING_APPROVE_CLAIM: "billing:approve_claim",
  /** Toggling the facility's active online payment gateway. */
  BILLING_MANAGE_GATEWAY: "billing:manage_gateway",

  /* inventory */
  INVENTORY_READ: "inventory:read",
  INVENTORY_WRITE: "inventory:write",
  INVENTORY_MANAGE_STOCK: "inventory:manage_stock",

  /* ancillary */
  ANTENATAL_READ: "antenatal:read",
  ANTENATAL_WRITE: "antenatal:write",
  PHYSIOTHERAPY_READ: "physiotherapy:read",
  PHYSIOTHERAPY_WRITE: "physiotherapy:write",
  REPORTS_READ: "medical_reports:read",
  REPORTS_WRITE: "medical_reports:write",
  REFERRALS_READ: "referrals:read",
  REFERRALS_WRITE: "referrals:write",
  FETAL_MONITORING_READ: "fetal_monitoring:read",
  FETAL_MONITORING_WRITE: "fetal_monitoring:write",

  /* dashboard */
  DASHBOARD_READ: "dashboard:read",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: readonly Permission[] = Object.values(PERMISSIONS);

/* ------------------------------------------------------------------ misc */

export const UNBILLED_AGE_DAYS = env.BILLING_UNBILLED_AGE_DAYS;
export const DEFAULT_CURRENCY = env.DEFAULT_CURRENCY;
export const DEFAULT_TIMEZONE = env.DEFAULT_TIMEZONE;