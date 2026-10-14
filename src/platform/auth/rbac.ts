/**
 * RBAC — ADR-005 layer one.
 *
 * Roles are DATA, so a hospital can be granted a custom role without a deploy.
 * This module holds the seed definitions for the built-in bundles and the pure
 * logic for resolving an effective permission set. Nothing here touches the
 * database; `service.ts` in the admin module does the reading.
 *
 * The distinction from RLS matters and is easy to blur:
 *   RBAC — may THIS USER do this?
 *   RLS  — whose data is THIS?
 */
import { ALL_PERMISSIONS, PERMISSIONS, type Permission } from "../../config/constants.js";
import { MissingPermissionError } from "./rbac-errors.js";

const P = PERMISSIONS;

/**
 * The built-in role bundles.
 *
 * Kept deliberately small and reviewable. A hospital's own roles are rows in the
 * `roles` table; these are only the starting set.
 */
export const SYSTEM_ROLES = {
  /**
   * Full control over the whole system.
   *
   * The administrator is the bootstrap role: it is the only built-in role that
   * can grant permissions, so it cannot depend on another role to hold a
   * capability. It therefore receives every permission in the catalogue, and
   * picks up new ones automatically as `ALL_PERMISSIONS` grows.
   */
  admin: {
    key: "admin" as const,
    name: "Administrator",
    description: "Full access to every module and setting, including clinical data.",
    permissions: [...ALL_PERMISSIONS] as Permission[],
  },

  /** Consulting clinician: sees patients, charts, and orders investigations. */
  doctor: {
    key: "doctor" as const,
    name: "Doctor",
    description: "Consults, charts, orders investigations, and prescribes.",
    permissions: [
      P.DASHBOARD_READ,
      P.PATIENTS_READ,
      P.PATIENTS_READ_PHI,
      P.PATIENTS_WRITE,
      P.SCHEDULING_READ,
      P.SCHEDULING_WRITE,
      P.ENCOUNTERS_READ,
      P.ENCOUNTERS_WRITE,
      P.ENCOUNTERS_SIGN,
      P.INPATIENT_READ,
      P.INPATIENT_WRITE,
      P.INPATIENT_ADMIT,
      P.INPATIENT_DISCHARGE,
      P.NURSING_READ,
      P.LAB_READ,
      P.LAB_WRITE,
      P.IMAGING_READ,
      P.IMAGING_WRITE,
      P.PHARMACY_READ,
      P.PHARMACY_WRITE,
      P.PROCEDURES_READ,
      P.PROCEDURES_WRITE,
      P.CONSUMABLES_READ,
      P.CONSUMABLES_WRITE,
      P.BILLING_READ,
      P.ANTENATAL_READ,
      P.ANTENATAL_WRITE,
      P.PHYSIOTHERAPY_READ,
      P.PHYSIOTHERAPY_WRITE,
      P.REPORTS_READ,
      P.REPORTS_WRITE,
      P.REFERRALS_READ,
      P.REFERRALS_WRITE,
      P.INVENTORY_READ,
    ] as Permission[],
  },

  /** Nursing: observations, task execution, medication administration. */
  nurse: {
    key: "nurse" as const,
    name: "Nurse",
    description: "Records observations, executes clinical tasks, administers medication.",
    permissions: [
      P.DASHBOARD_READ,
      P.PATIENTS_READ,
      P.PATIENTS_READ_PHI,
      P.SCHEDULING_READ,
      P.ENCOUNTERS_READ,
      P.INPATIENT_READ,
      P.INPATIENT_WRITE,
      P.NURSING_READ,
      P.NURSING_WRITE,
      P.NURSING_ADMINISTER,
      P.LAB_READ,
      P.IMAGING_READ,
      P.PHARMACY_READ,
      P.CONSUMABLES_READ,
      P.CONSUMABLES_WRITE,
      P.BILLING_READ,
      P.ANTENATAL_READ,
      P.PHYSIOTHERAPY_READ,
      P.REPORTS_READ,
    ] as Permission[],
  },

  pharmacist: {
    key: "pharmacist" as const,
    name: "Pharmacist",
    description: "Dispenses prescriptions and manages stock and expiry.",
    permissions: [
      P.DASHBOARD_READ,
      P.PATIENTS_READ,
      P.PATIENTS_READ_PHI,
      P.PHARMACY_READ,
      P.PHARMACY_WRITE,
      P.PHARMACY_DISPENSE,
      P.PHARMACY_MANAGE_STOCK,
      P.NURSING_READ,
      P.BILLING_READ,
      P.ENCOUNTERS_READ,
      P.INVENTORY_READ,
      P.INVENTORY_WRITE,
      P.INVENTORY_MANAGE_STOCK,
    ] as Permission[],
  },

  lab_technician: {
    key: "lab_technician" as const,
    name: "Laboratory technician",
    description: "Processes specimens, enters and approves results.",
    permissions: [
      P.DASHBOARD_READ,
      P.PATIENTS_READ,
      P.PATIENTS_READ_PHI,
      P.LAB_READ,
      P.LAB_WRITE,
      P.LAB_APPROVE,
      P.NURSING_READ,
      P.BILLING_READ,
    ] as Permission[],
  },

  billing_officer: {
    key: "billing_officer" as const,
    name: "Billing officer",
    description: "Raises invoices, receives payments, submits claims.",
    permissions: [
      P.DASHBOARD_READ,
      P.PATIENTS_READ,
      P.BILLING_READ,
      P.BILLING_WRITE,
      P.BILLING_APPROVE_CLAIM,
      P.BILLING_MANAGE_GATEWAY,
      P.LAB_READ,
      P.IMAGING_READ,
      P.PHARMACY_READ,
      P.PROCEDURES_READ,
      P.REPORTS_READ,
      P.REFERRALS_READ,
    ] as Permission[],
  },

  receptionist: {
    key: "receptionist" as const,
    name: "Receptionist",
    description: "Registers patients and books appointments.",
    permissions: [
      P.DASHBOARD_READ,
      P.PATIENTS_READ,
      P.PATIENTS_WRITE,
      P.SCHEDULING_READ,
      P.SCHEDULING_WRITE,
      P.BILLING_READ,
      P.BILLING_WRITE,
      P.REFERRALS_READ,
      P.REFERRALS_WRITE,
    ] as Permission[],
  },
} as const;

export type SystemRoleKey = keyof typeof SYSTEM_ROLES;

/** Every distinct permission granted by any built-in role. */
export const ALL_BUILT_IN_PERMISSIONS: Permission[] = [
  ...new Set(Object.values(SYSTEM_ROLES).flatMap((r) => r.permissions)),
];

/* --------------------------------------------------------------- resolution */

/**
 * Merges the permissions from several role bindings into one set.
 *
 * Roles are additive — holding `lab:read` and `lab:approve` grants both. There is
 * no deny rule, because a deny rule that can be expressed as "everyone except"
 * is a deny rule that will eventually exclude the wrong person. Exclusions are
 * modelled by not granting a role.
 */
export function resolvePermissions(roleKeys: Iterable<string>, custom: Iterable<string> = []): Set<string> {
  const out = new Set<string>(custom);
  for (const key of roleKeys) {
    const role = SYSTEM_ROLES[key as SystemRoleKey];
    if (!role) continue; // a facility's own custom role; its rows are already merged in
    for (const permission of role.permissions) out.add(permission);
  }
  return out;
}

/** Whether a permission set satisfies a requirement, honouring wildcards. */
export function satisfies(granted: ReadonlySet<string>, required: string): boolean {
  if (granted.has(required)) return true;
  // `lab:*` satisfies every `lab:…` requirement, so a facility can grant a whole
  // module without enumerating its actions.
  const [module] = required.split(":");
  return module !== undefined && granted.has(`${module}:*`);
}

/** All permissions a role grants, plus what `module:*` would add. */
export function expandWildcards(granted: ReadonlySet<string>): Set<string> {
  const out = new Set(granted);
  for (const permission of granted) {
    if (permission.endsWith(":*")) {
      const prefix = permission.slice(0, -1);
      for (const candidate of Object.values(PERMISSIONS)) {
        if (candidate.startsWith(prefix)) out.add(candidate);
      }
    }
  }
  return out;
}

/* -------------------------------------------------------- privileged actions */

/**
 * ADR-005 escalation rule: these actions require a stated reason, are recorded
 * in the audit log with the reason attached, and page the compliance officer.
 */
export const PRIVILEGED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  P.ADMIN_MANAGE_USERS,
  P.ADMIN_MANAGE_ROLES,
  P.BILLING_WRITE_OFF,
  P.LAB_APPROVE,
  P.ENCOUNTERS_SIGN,
  P.EMERGENCY_OVERRIDE,
  P.PATIENTS_MERGE,
]);

export const isPrivileged = (permission: string): boolean => PRIVILEGED_PERMISSIONS.has(permission as Permission);

/* --------------------------------------------------------------- guard */

/**
 * Service-layer guard. Complements the Express middleware: a use-case reached
 * from a job, the outbox worker, or a web route must be protected here too,
 * because those paths do not pass through the router.
 */
export function assertPermission(granted: ReadonlySet<string>, permission: string): void {
  if (!satisfies(granted, permission)) {
    throw new MissingPermissionError(permission);
  }
}

export function assertAnyPermission(granted: ReadonlySet<string>, ...permissions: string[]): void {
  if (!permissions.some((p) => satisfies(granted, p))) {
    throw new MissingPermissionError(permissions);
  }
}

export function assertAllPermissions(granted: ReadonlySet<string>, ...permissions: string[]): void {
  for (const permission of permissions) assertPermission(granted, permission);
}