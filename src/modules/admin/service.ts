/**
 * Admin module — service. Every rule about *who may do what* and *when*.
 *
 * §4.2: the repository holds queries, this holds decisions. Four rules shape it:
 *
 *   1. **Permission and tenant are asserted here, not only at the router.** The
 *      use-cases are reachable from the router today, but a job or a script must
 *      get the same answer. `requireActor()` supplies the actor from the request
 *      context, so the guard cannot be passed a different actor than the one the
 *      rest of the request uses.
 *   2. **Every write is one transaction, and its audit row is inside it.** A
 *      change and its audit entry cannot disagree about whether it happened.
 *   3. **An administrator cannot lock themselves out.** They may not change their
 *      own status or strip their own roles — the two actions whose mistake is
 *      most expensive to undo.
 *   4. **The invitation email is sent after the transaction commits.** A mail
 *      send is network I/O; doing it inside the transaction would hold a row lock
 *      for the duration of an SMTP conversation. If it fails, the invitation row
 *      survives and can be resent.
 */
import type { Prisma } from "@prisma/client";

import { PERMISSIONS } from "../../config/constants.js";
import { env } from "../../config/env.js";
import {
  checkPasswordPolicy,
  hashPassword,
  matchesPasswordHistory,
  randomToken,
  tokenDigest,
} from "../../platform/auth/crypto.js";
import { assertAnyPermission, assertPermission } from "../../platform/auth/rbac.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import { prisma } from "../../platform/db/prisma.js";
import {
  getContext,
  requireActor,
  runWithContext,
  type RequestContext,
} from "../../platform/db/request-context.js";
import { withReadTransaction, withTenantTransaction, type Tx } from "../../platform/db/transaction.js";
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  UnprocessableError,
  ValidationError,
} from "../../platform/errors/index.js";
import { acceptInvitationUrl, invitationEmail } from "../../platform/mail/templates.js";
import { sendMail } from "../../platform/mail/mailer.js";
import { addDays } from "../../shared/datetime.js";
import { newId } from "../../shared/ids.js";
import {
  keysetWhere,
  toEnvelope,
  type Paginated,
  type SortField,
} from "../../shared/pagination.js";
import * as repo from "./repository.js";
import type {
  AcceptInvitationInput,
  BulkCategoryRowResult,
  BulkCreateCategoriesInput,
  BulkCreateCategoriesResultWire,
  BulkCreateDepartmentsInput,
  BulkCreateDepartmentsResultWire,
  BulkDepartmentRowResult,
  BulkRegisterUsersInput,
  BulkRegisterUsersResultWire,
  BulkUserRowResult,
  CategoryBody,
  DepartmentBody,
  DepartmentWire,
  FacilitySettingsWire,
  InvitationAcceptedWire,
  InvitationPreviewWire,
  InvitationSentWire,
  InviteUserInput,
  ListUsersQuery,
  PermissionWire,
  RoleBody,
  RoleSummaryWire,
  RoleWire,
  SetUserRolesInput,
  SetUserStatusInput,
  StaffIdFormat,
  StaffUserWire,
  UpdateDepartmentInput,
  UpdateRoleInput,
  UpdateSettingsInput,
  UpdateUserInput,
  UpdateCategoryInput,
  UserCategoryWire,
} from "./schemas.js";

const P = PERMISSIONS;

/* ----------------------------------------------------------------- context */

/**
 * The request facts the service needs, passed in rather than read from `req`.
 *
 * A plain object keeps every function here callable from a script or a job
 * without fabricating an Express request.
 */
export interface AdminRequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export function contextFromRequest(input: {
  requestId: string;
  ip?: string | undefined;
  userAgent?: string | undefined;
}): AdminRequestContext {
  return {
    requestId: input.requestId,
    ipAddress: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  };
}

/**
 * Runs `fn` in a transaction whose tenant is `facilityId`, inside a request
 * context. A local copy of the auth module's helper — importing it across
 * modules would make one module's internals another's dependency (§4.3).
 *
 * The scope is synthesised, not blindly inherited: the public invitation flow has
 * no actor at all. The ambient actor is carried forward only when it already
 * belongs to `facilityId`, because the Prisma extension resolves the tenant as
 * `actor.facilityId ?? facilityId`.
 */
function withFacility<T>(facilityId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const ambient = getContext();
  const actor =
    ambient?.actor !== undefined && ambient.actor.facilityId === facilityId ? ambient.actor : undefined;
  const scoped: RequestContext = {
    requestId: ambient?.requestId ?? "n/a",
    startedAt: ambient?.startedAt ?? Date.now(),
    facilityId,
    ...(ambient?.tags === undefined ? {} : { tags: ambient.tags }),
    ...(actor === undefined ? {} : { actor }),
  };
  return runWithContext(scoped, () => withTenantTransaction(fn, { facilityId }));
}

function auditMeta(ctx: AdminRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    ...(ctx.ipAddress === null ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null ? {} : { userAgent: ctx.userAgent }),
  };
}

/* -------------------------------------------------------------- sorting */

/** Newest members first; `id` is the tiebreaker a cursor needs to be stable. */
const USER_ORDER: SortField[] = [
  { field: "createdAt", direction: "desc" },
  { field: "id", direction: "desc" },
];

const membershipSortValues = (row: repo.StaffMembershipRow): string[] => [
  row.createdAt.toISOString(),
  row.id,
];

/* ---------------------------------------------------------------- mapping */

function toStaffUser(
  membership: repo.StaffMembershipRow,
  roles: RoleSummaryWire[],
  hasPendingInvitation: boolean,
): StaffUserWire {
  return {
    id: membership.user.id,
    membershipId: membership.id,
    email: membership.user.email,
    firstName: membership.user.firstName,
    lastName: membership.user.lastName,
    displayName: `${membership.user.firstName} ${membership.user.lastName}`.trim(),
    title: membership.user.title,
    speciality: membership.user.speciality,
    status: membership.user.status,
    staffNumber: membership.staffNumber,
    department: membership.department,
    category: membership.category,
    roles,
    isDefault: membership.isDefault,
    active: membership.active,
    hasPendingInvitation,
    lastLoginAt: membership.user.lastLoginAt?.toISOString() ?? null,
    createdAt: membership.createdAt.toISOString(),
  };
}

function groupRoles(
  rows: Array<{ userId: string; role: { id: string; key: string; name: string } | null }>,
): Map<string, RoleSummaryWire[]> {
  const out = new Map<string, RoleSummaryWire[]>();
  for (const row of rows) {
    if (row.role === null) continue;
    const list = out.get(row.userId) ?? [];
    list.push({ id: row.role.id, key: row.role.key, name: row.role.name });
    out.set(row.userId, list);
  }
  return out;
}

function toDepartmentWire(
  row: { id: string; name: string; code: string | null; description: string | null; active: boolean; sortOrder: number; createdAt: Date; updatedAt: Date },
  staffCount: number,
): DepartmentWire {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    description: row.description,
    active: row.active,
    sortOrder: row.sortOrder,
    staffCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toCategoryWire(
  row: { id: string; name: string; key: string; description: string | null; active: boolean; sortOrder: number; createdAt: Date; updatedAt: Date },
  staffCount: number,
): UserCategoryWire {
  return {
    id: row.id,
    name: row.name,
    key: row.key,
    description: row.description,
    active: row.active,
    sortOrder: row.sortOrder,
    staffCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRoleWire(
  row: { id: string; key: string; name: string; description: string | null; isSystem: boolean; facilityId: string | null; createdAt: Date; updatedAt: Date },
  permissions: string[],
  userCount: number,
): RoleWire {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    isSystem: row.isSystem,
    facilityId: row.facilityId,
    permissions,
    userCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPermissionWire(row: { key: string; module: string; action: string; description: string | null; isPrivileged: boolean }): PermissionWire {
  return {
    key: row.key,
    module: row.module,
    action: row.action,
    description: row.description,
    isPrivileged: row.isPrivileged,
  };
}

/* ------------------------------------------------------------ validation */

/** Resolves role ids to rows, rejecting unknown and cross-facility roles. */
async function resolveRoles(tx: Tx, facilityId: string, roleIds: string[]) {
  const roles = await repo.findRolesByIds(tx, roleIds);
  const known = new Map(roles.map((role) => [role.id, role]));
  const unknown = roleIds.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new ValidationError("One or more roles do not exist.", {
      details: { roleIds: unknown.join(", ") },
    });
  }
  const foreign = roles.filter((role) => role.facilityId !== null && role.facilityId !== facilityId);
  if (foreign.length > 0) {
    throw new ValidationError("One or more roles belong to another facility.", {
      details: { roleIds: foreign.map((role) => role.id).join(", ") },
    });
  }
  return roles;
}

/** Resolves permission keys to rows, rejecting unknown keys. */
async function resolvePermissions(tx: Tx, keys: string[]) {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return [];
  const rows = await repo.findPermissionsByKeys(tx, unique);
  const known = new Set(rows.map((row) => row.key));
  const unknown = unique.filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new ValidationError("One or more permissions do not exist.", {
      details: { permissions: unknown.join(", ") },
    });
  }
  return rows;
}

/** `"Head Nurse"` → `"head_nurse"`; never empty and never starting with a digit. */
function deriveKey(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  if (slug.length === 0) return "category";
  return /^[a-z]/.test(slug) ? slug : `c_${slug}`;
}

/** A key that is not yet taken at this facility, appending a suffix when needed. */
async function uniqueCategoryKey(tx: Tx, facilityId: string, base: string): Promise<string> {
  let candidate = base.slice(0, 48);
  let suffix = 1;
  for (;;) {
    const clash = await repo.findCategoryByKey(tx, facilityId, candidate);
    if (clash === null) return candidate;
    suffix += 1;
    const tail = `_${suffix}`;
    candidate = `${base.slice(0, 48 - tail.length)}${tail}`;
  }
}

/* ------------------------------------------------------------------- users */

export async function listUsers(query: ListUsersQuery): Promise<Paginated<StaffUserWire>> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);
  const now = new Date();

  return withReadTransaction(async (tx) => {
    const base: Prisma.UserFacilityWhereInput = { facilityId: actor.facilityId };
    if (query.departmentId !== undefined) base.departmentId = query.departmentId;
    if (query.categoryId !== undefined) base.categoryId = query.categoryId;
    if (query.status !== undefined) base.user = { status: query.status };

    // `search` and `roleId` are resolved against their own tables and combined as
    // one `userId IN (…)`, keeping the membership query to indexed scalars.
    let resolved: string[] | null = null;
    if (query.search !== undefined) resolved = await repo.findUserIdsMatching(tx, query.search);
    if (query.roleId !== undefined) {
      const withRole = await repo.findUserIdsByRole(tx, query.roleId);
      const allowed = new Set(withRole);
      resolved = resolved === null ? withRole : resolved.filter((id) => allowed.has(id));
    }
    if (resolved !== null) base.userId = { in: resolved };

    const where = (keysetWhere(base, USER_ORDER, query.cursor) ?? base) as Prisma.UserFacilityWhereInput;
    const rows = await repo.listMemberships(
      tx,
      where,
      [{ createdAt: "desc" }, { id: "desc" }],
      query.limit + 1,
    );

    const envelope = toEnvelope({
      rows,
      limit: query.limit,
      orderBy: USER_ORDER,
      sortValuesOf: membershipSortValues,
    });

    const userIds = envelope.data.map((row) => row.userId);
    const roleRows = userIds.length > 0 ? await repo.listUserRoles(tx, userIds) : [];
    const roleMap = groupRoles(roleRows);
    const pendingRows = userIds.length > 0 ? await repo.listActiveInvitationUserIds(tx, userIds, now) : [];
    const pending = new Set(pendingRows);

    return {
      ...envelope,
      data: envelope.data.map((row) =>
        toStaffUser(
          row,
          roleMap.get(row.userId) ?? [],
          pending.has(row.userId) || row.user.mustChangePassword,
        ),
      ),
    };
  });
}

interface PreparedInvitation {
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  token?: string;
  temporaryPassword?: string;
  expiresAt?: Date;
  facilityName: string;
  roleNames: string[];
  departmentName: string;
  staffNumber?: string | null;
}

function createTemporaryPassword(): string {
  for (;;) {
    const password = randomToken(24);
    if (Object.keys(checkPasswordPolicy(password)).length === 0) return password;
  }
}

export function generateStaffId(format: StaffIdFormat, sequence: number, date: Date = new Date()): string {
  const sep = format.separator === "none" ? "" : format.separator;
  const yearStr = format.includeYear
    ? format.yearFormat === "YY"
      ? date.getFullYear().toString().slice(-2)
      : date.getFullYear().toString()
    : "";
  const paddedNum = String(sequence).padStart(format.padding, "0");

  if (yearStr) {
    return `${format.prefix}${sep}${yearStr}${sep}${paddedNum}`;
  }
  return `${format.prefix}${sep}${paddedNum}`;
}

export function parseStaffIdFormat(rawSettings: unknown): StaffIdFormat {
  const settings = (rawSettings && typeof rawSettings === "object" ? rawSettings : {}) as Record<string, any>;
  const raw = settings.staffIdFormat ?? {};
  return {
    enabled: raw.enabled !== false,
    prefix: typeof raw.prefix === "string" && raw.prefix.trim() ? raw.prefix.trim().toUpperCase() : "STF",
    separator: ["-", "/", ".", "none"].includes(raw.separator) ? raw.separator : "-",
    includeYear: Boolean(raw.includeYear),
    yearFormat: raw.yearFormat === "YY" ? "YY" : "YYYY",
    padding: typeof raw.padding === "number" && raw.padding >= 3 && raw.padding <= 8 ? raw.padding : 4,
    nextNumber: typeof raw.nextNumber === "number" && raw.nextNumber >= 1 ? raw.nextNumber : 1,
  };
}

export async function allocateStaffId(
  tx: Tx,
  facilityId: string,
  now: Date = new Date(),
): Promise<string | null> {
  const facility = await repo.findFacilityWithSettings(tx, facilityId);
  if (!facility) return null;

  const currentSettings = (facility.settings && typeof facility.settings === "object" ? facility.settings : {}) as Record<string, any>;
  const format = parseStaffIdFormat(currentSettings);
  if (!format.enabled) return null;

  let currentNum = format.nextNumber;
  let candidate = "";
  let attempts = 0;

  while (attempts < 1000) {
    candidate = generateStaffId(format, currentNum, now);
    const existing = await repo.findMembershipByStaffNumber(tx, facilityId, candidate);
    currentNum++;
    if (!existing) {
      break;
    }
    attempts++;
  }

  const updatedSettings = {
    ...currentSettings,
    staffIdFormat: {
      ...format,
      nextNumber: currentNum,
    },
  };

  await repo.updateFacilitySettingsJson(tx, facilityId, updatedSettings);
  return candidate;
}

async function deliverInvitation(
  prepared: PreparedInvitation,
  inviterName: string,
  message: string | undefined,
): Promise<{ accepted: boolean; failed: boolean }> {
  try {
    const result = await sendMail(
      invitationEmail({
        to: prepared.email,
        firstName: prepared.firstName,
        lastName: prepared.lastName,
        facilityName: prepared.facilityName,
        inviterName,
        roleNames: prepared.roleNames,
        departmentName: prepared.departmentName,
        ...(prepared.token ? { acceptUrl: acceptInvitationUrl(prepared.token) } : {}),
        ...(prepared.temporaryPassword ? { temporaryPassword: prepared.temporaryPassword } : {}),
        ...(prepared.expiresAt === undefined ? {} : { expiresAt: prepared.expiresAt }),
        message,
      }),
    );
    return { accepted: result.accepted, failed: false };
  } catch (error) {
    if (
      prepared.temporaryPassword !== undefined &&
      error instanceof InternalError &&
      error.code === "mail_delivery_failed"
    ) {
      return { accepted: false, failed: true };
    }
    throw error;
  }
}

export async function inviteUser(
  input: InviteUserInput,
  ctx: AdminRequestContext,
): Promise<InvitationSentWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  const email = input.email.trim().toLowerCase();
  const now = new Date();
  const expiresAt = addDays(now, env.INVITATION_TTL_DAYS);

  const prepared = await withFacility(actor.facilityId, async (tx): Promise<PreparedInvitation> => {
    const department = await repo.findDepartmentById(tx, input.departmentId);
    if (department === null || department.facilityId !== actor.facilityId) {
      throw new ValidationError("That department does not exist.", {
        details: { departmentId: "unknown department" },
      });
    }
    const category = input.categoryId === undefined ? null : await repo.findCategoryById(tx, input.categoryId);
    if (input.categoryId !== undefined && (category === null || category.facilityId !== actor.facilityId)) {
      throw new ValidationError("That category does not exist.", {
        details: { categoryId: "unknown category" },
      });
    }
    const roles = await resolveRoles(tx, actor.facilityId, input.roleIds);

    let user = await repo.findUserByEmail(tx, email);
    let createNew = false;
    let temporaryPassword: string | undefined;
    let token: string | undefined;
    if (user === null) {
      createNew = true;
      temporaryPassword = createTemporaryPassword();
      user = await repo.createUser(tx, {
        id: newId(),
        email,
        firstName: input.firstName,
        lastName: input.lastName,
        passwordHash: await hashPassword(temporaryPassword),
        title: input.title ?? null,
        speciality: input.speciality ?? null,
        status: "Active",
        mustChangePassword: true,
      });
    } else {
      const existing = await repo.findMembership(tx, actor.facilityId, user.id);
      if (existing !== null) {
        throw new ConflictError("This person is already a member of this facility.", {
          details: { email },
        });
      }
      const patch: Prisma.UserUpdateInput = {};
      if (user.title === null && input.title !== undefined) patch.title = input.title;
      if (user.speciality === null && input.speciality !== undefined) patch.speciality = input.speciality;
      if (Object.keys(patch).length > 0) await repo.updateUser(tx, user.id, patch);
    }

    const existingMemberships = createNew ? 0 : await repo.countMembershipsForUser(tx, user.id);

    let staffNumber = input.staffNumber?.trim() || null;
    if (!staffNumber) {
      const allocated = await allocateStaffId(tx, actor.facilityId, now);
      if (allocated) staffNumber = allocated;
    }

    await repo.createMembership(tx, {
      id: newId(),
      userId: user.id,
      facilityId: actor.facilityId,
      departmentId: department.id,
      categoryId: category?.id ?? null,
      staffNumber,
      isDefault: existingMemberships === 0,
    });
    await repo.addUserRoles(tx, user.id, roles.map((role) => role.id));

    if (temporaryPassword === undefined) {
      // Existing global accounts retain the one-time link flow; never replace an
      // established password just because the account joins another facility.
      await repo.invalidateInvitations(tx, user.id, now);
      token = randomToken();
      await repo.createToken(tx, {
        id: newId(),
        userId: user.id,
        purpose: "StaffInvitation",
        tokenHash: tokenDigest(token),
        expiresAt,
        metadata: {
          facilityId: actor.facilityId,
          roleIds: roles.map((role) => role.id),
          departmentId: department.id,
          categoryId: category?.id ?? null,
          staffNumber,
        },
      });
    }

    await writeAudit(
      tx,
      {
        action: "admin.user_invited",
        entityType: "user",
        entityId: user.id,
        after: {
          email: user.email,
          departmentId: department.id,
          categoryId: category?.id ?? null,
          roleIds: roles.map((role) => role.id),
          staffNumber,
        },
      },
      auditMeta(ctx),
    );

    const facility = await repo.findFacilityById(tx, actor.facilityId);
    return {
      userId: user.id,
      email: user.email,
      firstName: input.firstName,
      lastName: input.lastName,
      ...(token === undefined ? {} : { token }),
      ...(temporaryPassword === undefined ? {} : { temporaryPassword }),
      ...(token === undefined ? {} : { expiresAt }),
      facilityName: facility?.name ?? "your facility",
      roleNames: roles.map((role) => role.name),
      departmentName: department.name,
      staffNumber,
    };
  });

  const delivery = await deliverInvitation(prepared, actor.displayName, input.message);
  return {
    userId: prepared.userId,
    email: prepared.email,
    ...(prepared.expiresAt === undefined ? {} : { expiresAt: prepared.expiresAt.toISOString() }),
    emailStatus: delivery.accepted ? "accepted" : delivery.failed ? "failed" : "not_sent",
    ...(!delivery.accepted && prepared.temporaryPassword
      ? { temporaryPassword: prepared.temporaryPassword }
      : {}),
    staffNumber: prepared.staffNumber,
  };
}

export async function resendInvitation(
  userId: string,
  ctx: AdminRequestContext,
): Promise<InvitationSentWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  const now = new Date();
  const expiresAt = addDays(now, env.INVITATION_TTL_DAYS);

  const prepared = await withFacility(actor.facilityId, async (tx): Promise<PreparedInvitation> => {
    const membership = await repo.findMembership(tx, actor.facilityId, userId);
    if (membership === null || membership.user.deletedAt !== null) {
      throw new NotFoundError("Staff member");
    }
    const isTemporaryPasswordAccount = membership.user.status === "Active" && membership.user.mustChangePassword;
    if (membership.user.status === "Active" && !isTemporaryPasswordAccount) {
      throw new ConflictError("This account has already been activated.", {
        details: { userId },
      });
    }
    if (membership.user.status !== "Pending" && !isTemporaryPasswordAccount) {
      throw new ConflictError("An invitation cannot be resent for an inactive account.", {
        details: { userId, status: membership.user.status },
      });
    }

    const roleRows = await repo.listUserRoles(tx, [userId]);
    const roleNames = roleRows.flatMap((row) => (row.role === null ? [] : [row.role.name]));

    let token: string | undefined;
    let temporaryPassword: string | undefined;
    if (isTemporaryPasswordAccount) {
      temporaryPassword = createTemporaryPassword();
      await repo.updateUser(tx, userId, {
        passwordHash: await hashPassword(temporaryPassword),
        mustChangePassword: true,
        passwordChangedAt: now,
      });
    } else {
      await repo.invalidateInvitations(tx, userId, now);
      token = randomToken();
      await repo.createToken(tx, {
        id: newId(),
        userId,
        purpose: "StaffInvitation",
        tokenHash: tokenDigest(token),
        expiresAt,
        metadata: {
          facilityId: actor.facilityId,
          roleIds: roleRows.flatMap((row) => (row.role === null ? [] : [row.role.id])),
          departmentId: membership.department?.id ?? null,
          categoryId: membership.category?.id ?? null,
          staffNumber: membership.staffNumber,
        },
      });
    }

    await writeAudit(
      tx,
      {
        action: "admin.user_invitation_resent",
        entityType: "user",
        entityId: userId,
        after: { email: membership.user.email },
      },
      auditMeta(ctx),
    );

    const facility = await repo.findFacilityById(tx, actor.facilityId);
    return {
      userId,
      email: membership.user.email,
      firstName: membership.user.firstName,
      lastName: membership.user.lastName,
      ...(token === undefined ? {} : { token }),
      ...(temporaryPassword === undefined ? {} : { temporaryPassword }),
      ...(token === undefined ? {} : { expiresAt }),
      facilityName: facility?.name ?? "your facility",
      roleNames,
      departmentName: membership.department?.name ?? "Unassigned",
    };
  });

  const delivery = await deliverInvitation(prepared, actor.displayName, undefined);
  return {
    userId: prepared.userId,
    email: prepared.email,
    ...(prepared.expiresAt === undefined ? {} : { expiresAt: prepared.expiresAt.toISOString() }),
    emailStatus: delivery.accepted ? "accepted" : delivery.failed ? "failed" : "not_sent",
    ...(!delivery.accepted && prepared.temporaryPassword
      ? { temporaryPassword: prepared.temporaryPassword }
      : {}),
  };
}

export async function updateUser(
  userId: string,
  input: UpdateUserInput,
  ctx: AdminRequestContext,
): Promise<StaffUserWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const membership = await repo.findMembership(tx, actor.facilityId, userId);
    if (membership === null || membership.user.deletedAt !== null) throw new NotFoundError("Staff member");

    const userData: Prisma.UserUpdateInput = {};
    if (input.firstName !== undefined) userData.firstName = input.firstName;
    if (input.lastName !== undefined) userData.lastName = input.lastName;
    if (input.title !== undefined) userData.title = input.title;
    if (input.speciality !== undefined) userData.speciality = input.speciality;
    if (Object.keys(userData).length > 0) await repo.updateUser(tx, userId, userData);

    const membershipData: Prisma.UserFacilityUncheckedUpdateInput = {};
    if (input.staffNumber !== undefined) membershipData.staffNumber = input.staffNumber;
    if (input.departmentId !== undefined) {
      if (input.departmentId === null) throw new ValidationError("A staff member must belong to a department.", { details: { departmentId: "required" } });
      const department = await repo.findDepartmentById(tx, input.departmentId);
      if (department === null || department.facilityId !== actor.facilityId) {
        throw new ValidationError("That department does not exist.", { details: { departmentId: "unknown department" } });
      }
      membershipData.departmentId = department.id;
    }
    if (input.categoryId !== undefined) {
      if (input.categoryId === null) {
        membershipData.categoryId = null;
      } else {
        const category = await repo.findCategoryById(tx, input.categoryId);
        if (category === null || category.facilityId !== actor.facilityId) {
          throw new ValidationError("That category does not exist.", { details: { categoryId: "unknown category" } });
        }
        membershipData.categoryId = category.id;
      }
    }
    if (Object.keys(membershipData).length > 0) {
      await repo.updateMembership(tx, membership.id, membershipData);
    }

    await writeAudit(
      tx,
      {
        action: "admin.user_updated",
        entityType: "user",
        entityId: userId,
        after: { email: membership.user.email, fields: Object.keys({ ...userData, ...membershipData }) },
      },
      auditMeta(ctx),
    );

    return loadStaffUser(tx, actor.facilityId, userId);
  });
}

export async function setUserRoles(
  userId: string,
  input: SetUserRolesInput,
  ctx: AdminRequestContext,
): Promise<StaffUserWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);
  if (userId === actor.userId) {
    throw new ForbiddenError("You cannot change your own roles.", {
      details: { reason: "self_role_change" },
    });
  }

  return withFacility(actor.facilityId, async (tx) => {
    const membership = await repo.findMembership(tx, actor.facilityId, userId);
    if (membership === null || membership.user.deletedAt !== null) throw new NotFoundError("Staff member");
    await resolveRoles(tx, actor.facilityId, input.roleIds);
    await repo.replaceUserRoles(tx, userId, input.roleIds);

    await writeAudit(
      tx,
      {
        action: "admin.user_roles_changed",
        entityType: "user",
        entityId: userId,
        after: { roleIds: input.roleIds, email: membership.user.email },
      },
      auditMeta(ctx),
    );

    return loadStaffUser(tx, actor.facilityId, userId);
  });
}

export async function setUserStatus(
  userId: string,
  input: SetUserStatusInput,
  ctx: AdminRequestContext,
): Promise<StaffUserWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);
  if (userId === actor.userId) {
    throw new ForbiddenError("You cannot change your own account status.", {
      details: { reason: "self_status_change" },
    });
  }

  return withFacility(actor.facilityId, async (tx) => {
    const membership = await repo.findMembership(tx, actor.facilityId, userId);
    if (membership === null || membership.user.deletedAt !== null) throw new NotFoundError("Staff member");

    await repo.updateUser(tx, userId, { status: input.status });
    if (input.status !== "Active") {
      // A suspended or disabled account must not keep a live session.
      await repo.revokeUserSessions(tx, userId, actor.facilityId, "admin_status_change", new Date());
    }

    await writeAudit(
      tx,
      {
        action: input.status === "Active" ? "admin.user_reactivated" : "admin.user_suspended",
        entityType: "user",
        entityId: userId,
        after: { status: input.status, reason: input.reason ?? null, email: membership.user.email },
      },
      auditMeta(ctx),
    );

    return loadStaffUser(tx, actor.facilityId, userId);
  });
}

async function loadStaffUser(tx: Tx, facilityId: string, userId: string): Promise<StaffUserWire> {
  const membership = await repo.findMembership(tx, facilityId, userId);
  if (membership === null) throw new NotFoundError("Staff member");
  const roleRows = await repo.listUserRoles(tx, [userId]);
  const pending = await repo.listActiveInvitationUserIds(tx, [userId], new Date());
  return toStaffUser(
    membership,
    groupRoles(roleRows).get(userId) ?? [],
    pending.length > 0 || membership.user.mustChangePassword,
  );
}

/* ------------------------------------------------------------- departments */

export async function listDepartments(): Promise<DepartmentWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withReadTransaction(async (tx) => {
    const [rows, tally] = await Promise.all([
      repo.listDepartments(tx, actor.facilityId),
      repo.tallyMembershipKeys(tx, actor.facilityId),
    ]);
    const counts = new Map<string, number>();
    for (const membership of tally) {
      if (membership.departmentId !== null) {
        counts.set(membership.departmentId, (counts.get(membership.departmentId) ?? 0) + 1);
      }
    }
    return rows.map((row) => toDepartmentWire(row, counts.get(row.id) ?? 0));
  });
}

export async function createDepartment(
  input: DepartmentBody,
  ctx: AdminRequestContext,
): Promise<DepartmentWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const clash = await repo.findDepartmentByName(tx, actor.facilityId, input.name);
    if (clash !== null) {
      throw new ConflictError("A department with that name already exists.", {
        details: { name: input.name },
      });
    }
    const row = await repo.createDepartment(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      name: input.name,
      code: input.code ?? null,
      description: input.description ?? null,
      active: input.active ?? true,
      sortOrder: input.sortOrder ?? 0,
    });
    await writeAudit(
      tx,
      { action: "admin.department_created", entityType: "department", entityId: row.id, after: { name: row.name } },
      auditMeta(ctx),
    );
    return toDepartmentWire(row, 0);
  });
}

export async function bulkCreateDepartments(
  input: BulkCreateDepartmentsInput,
  ctx: AdminRequestContext,
): Promise<BulkCreateDepartmentsResultWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  const results: BulkDepartmentRowResult[] = [];
  let createdCount = 0;
  let failedCount = 0;

  for (let i = 0; i < input.departments.length; i++) {
    const item = input.departments[i]!;
    const name = item.name.trim();

    try {
      const createdDept = await withFacility(actor.facilityId, async (tx) => {
        const clash = await repo.findDepartmentByName(tx, actor.facilityId, name);
        if (clash !== null) {
          throw new ConflictError(`A department with name "${name}" already exists.`);
        }

        const row = await repo.createDepartment(tx, {
          id: newId(),
          facilityId: actor.facilityId,
          name,
          code: item.code?.trim() || null,
          description: item.description?.trim() || null,
          active: item.active !== false,
          sortOrder: item.sortOrder ?? 0,
        });

        await writeAudit(
          tx,
          {
            action: "admin.department_created",
            entityType: "department",
            entityId: row.id,
            after: { name: row.name, code: row.code },
          },
          auditMeta(ctx),
        );

        return row;
      });

      createdCount++;
      results.push({
        index: i,
        name: createdDept.name,
        code: createdDept.code,
        success: true,
        departmentId: createdDept.id,
      });
    } catch (err: any) {
      failedCount++;
      results.push({
        index: i,
        name,
        code: item.code,
        success: false,
        error: err.message || "Failed to create department.",
      });
    }
  }

  return {
    total: input.departments.length,
    createdCount,
    failedCount,
    results,
  };
}

export async function updateDepartment(
  id: string,
  input: UpdateDepartmentInput,
  ctx: AdminRequestContext,
): Promise<DepartmentWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findDepartmentById(tx, id);
    if (existing === null || existing.facilityId !== actor.facilityId) throw new NotFoundError("Department");

    if (input.name !== undefined && input.name !== existing.name) {
      const clash = await repo.findDepartmentByName(tx, actor.facilityId, input.name);
      if (clash !== null && clash.id !== id) {
        throw new ConflictError("A department with that name already exists.", { details: { name: input.name } });
      }
    }

    const row = await repo.updateDepartment(tx, id, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.active === undefined ? {} : { active: input.active }),
      ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }),
    });
    await writeAudit(
      tx,
      {
        action: "admin.department_updated",
        entityType: "department",
        entityId: id,
        before: { name: existing.name, active: existing.active },
        after: { name: row.name, active: row.active },
      },
      auditMeta(ctx),
    );
    const staffCount = await repo.countMembershipsByDepartment(tx, id);
    return toDepartmentWire(row, staffCount);
  });
}

export async function deleteDepartment(id: string, ctx: AdminRequestContext): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  await withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findDepartmentById(tx, id);
    if (existing === null || existing.facilityId !== actor.facilityId) throw new NotFoundError("Department");

    const staffCount = await repo.countMembershipsByDepartment(tx, id);
    if (staffCount > 0) {
      throw new ConflictError("Reassign the staff in this department before deleting it.", {
        details: { staffCount },
      });
    }
    await repo.deleteDepartment(tx, id);
    await writeAudit(
      tx,
      { action: "admin.department_deleted", entityType: "department", entityId: id, before: { name: existing.name } },
      auditMeta(ctx),
    );
  });
}

export async function assignStaffToDepartment(
  departmentId: string,
  userIds: string[],
  ctx: AdminRequestContext,
): Promise<DepartmentWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const department = await repo.findDepartmentById(tx, departmentId);
    if (department === null || department.facilityId !== actor.facilityId) {
      throw new NotFoundError("Department");
    }

    for (const userId of userIds) {
      const membership = await repo.findMembership(tx, actor.facilityId, userId);
      if (membership !== null && membership.user.deletedAt === null) {
        await repo.updateMembership(tx, membership.id, { departmentId: department.id });
      }
    }

    await writeAudit(
      tx,
      {
        action: "admin.department_staff_assigned",
        entityType: "department",
        entityId: department.id,
        after: { assignedUserCount: userIds.length },
      },
      auditMeta(ctx),
    );

    const staffCount = await repo.countMembershipsByDepartment(tx, department.id);
    return toDepartmentWire(department, staffCount);
  });
}

export async function listDepartmentStaff(departmentId: string): Promise<StaffUserWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);
  const result = await listUsers({ departmentId, limit: 100 });
  return result.data;
}

/* -------------------------------------------------------------- categories */

export async function listCategories(): Promise<UserCategoryWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withReadTransaction(async (tx) => {
    const [rows, tally] = await Promise.all([
      repo.listCategories(tx, actor.facilityId),
      repo.tallyMembershipKeys(tx, actor.facilityId),
    ]);
    const counts = new Map<string, number>();
    for (const membership of tally) {
      if (membership.categoryId !== null) {
        counts.set(membership.categoryId, (counts.get(membership.categoryId) ?? 0) + 1);
      }
    }
    return rows.map((row) => toCategoryWire(row, counts.get(row.id) ?? 0));
  });
}

export async function createCategory(
  input: CategoryBody,
  ctx: AdminRequestContext,
): Promise<UserCategoryWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const nameClash = await repo.findCategoryByName(tx, actor.facilityId, input.name);
    if (nameClash !== null) {
      throw new ConflictError("A category with that name already exists.", { details: { name: input.name } });
    }
    const key = input.key ?? (await uniqueCategoryKey(tx, actor.facilityId, deriveKey(input.name)));
    if (input.key !== undefined) {
      const keyClash = await repo.findCategoryByKey(tx, actor.facilityId, input.key);
      if (keyClash !== null) {
        throw new ConflictError("A category with that key already exists.", { details: { key: input.key } });
      }
    }

    const row = await repo.createCategory(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      name: input.name,
      key,
      description: input.description ?? null,
      active: input.active ?? true,
      sortOrder: input.sortOrder ?? 0,
    });
    await writeAudit(
      tx,
      { action: "admin.user_category_created", entityType: "user_category", entityId: row.id, after: { name: row.name, key: row.key } },
      auditMeta(ctx),
    );
    return toCategoryWire(row, 0);
  });
}

export async function bulkCreateCategories(
  input: BulkCreateCategoriesInput,
  ctx: AdminRequestContext,
): Promise<BulkCreateCategoriesResultWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  const results: BulkCategoryRowResult[] = [];
  let createdCount = 0;
  let failedCount = 0;

  for (let i = 0; i < input.categories.length; i++) {
    const item = input.categories[i]!;
    const name = item.name.trim();

    try {
      const createdCategory = await withFacility(actor.facilityId, async (tx) => {
        const nameClash = await repo.findCategoryByName(tx, actor.facilityId, name);
        if (nameClash !== null) {
          throw new ConflictError(`A category with name "${name}" already exists.`);
        }

        const key =
          item.key?.trim() ||
          (await uniqueCategoryKey(tx, actor.facilityId, deriveKey(name)));

        if (item.key?.trim()) {
          const keyClash = await repo.findCategoryByKey(tx, actor.facilityId, key);
          if (keyClash !== null) {
            throw new ConflictError(`A category with key "${key}" already exists.`);
          }
        }

        const row = await repo.createCategory(tx, {
          id: newId(),
          facilityId: actor.facilityId,
          name,
          key,
          description: item.description?.trim() || null,
          active: item.active !== false,
          sortOrder: item.sortOrder ?? 0,
        });

        await writeAudit(
          tx,
          {
            action: "admin.user_category_created",
            entityType: "user_category",
            entityId: row.id,
            after: { name: row.name, key: row.key },
          },
          auditMeta(ctx),
        );

        return row;
      });

      createdCount++;
      results.push({
        index: i,
        name: createdCategory.name,
        key: createdCategory.key,
        success: true,
        categoryId: createdCategory.id,
      });
    } catch (err: any) {
      failedCount++;
      results.push({
        index: i,
        name,
        key: item.key,
        success: false,
        error: err.message || "Failed to create category.",
      });
    }
  }

  return {
    total: input.categories.length,
    createdCount,
    failedCount,
    results,
  };
}

export async function updateCategory(
  id: string,
  input: UpdateCategoryInput,
  ctx: AdminRequestContext,
): Promise<UserCategoryWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findCategoryById(tx, id);
    if (existing === null || existing.facilityId !== actor.facilityId) throw new NotFoundError("Category");

    if (input.name !== undefined && input.name !== existing.name) {
      const clash = await repo.findCategoryByName(tx, actor.facilityId, input.name);
      if (clash !== null && clash.id !== id) {
        throw new ConflictError("A category with that name already exists.", { details: { name: input.name } });
      }
    }
    if (input.key !== undefined && input.key !== existing.key) {
      const clash = await repo.findCategoryByKey(tx, actor.facilityId, input.key);
      if (clash !== null && clash.id !== id) {
        throw new ConflictError("A category with that key already exists.", { details: { key: input.key } });
      }
    }

    const row = await repo.updateCategory(tx, id, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.key === undefined ? {} : { key: input.key }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.active === undefined ? {} : { active: input.active }),
      ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }),
    });
    await writeAudit(
      tx,
      {
        action: "admin.user_category_updated",
        entityType: "user_category",
        entityId: id,
        before: { name: existing.name, key: existing.key, active: existing.active },
        after: { name: row.name, key: row.key, active: row.active },
      },
      auditMeta(ctx),
    );
    const staffCount = await repo.countMembershipsByCategory(tx, id);
    return toCategoryWire(row, staffCount);
  });
}

export async function deleteCategory(id: string, ctx: AdminRequestContext): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  await withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findCategoryById(tx, id);
    if (existing === null || existing.facilityId !== actor.facilityId) throw new NotFoundError("Category");

    const staffCount = await repo.countMembershipsByCategory(tx, id);
    if (staffCount > 0) {
      throw new ConflictError("Reassign the staff in this category before deleting it.", {
        details: { staffCount },
      });
    }
    await repo.deleteCategory(tx, id);
    await writeAudit(
      tx,
      { action: "admin.user_category_deleted", entityType: "user_category", entityId: id, before: { name: existing.name, key: existing.key } },
      auditMeta(ctx),
    );
  });
}

export async function assignStaffToCategory(
  categoryId: string,
  userIds: string[],
  ctx: AdminRequestContext,
): Promise<UserCategoryWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const category = await repo.findCategoryById(tx, categoryId);
    if (category === null || category.facilityId !== actor.facilityId) {
      throw new NotFoundError("Category");
    }

    for (const userId of userIds) {
      const membership = await repo.findMembership(tx, actor.facilityId, userId);
      if (membership !== null && membership.user.deletedAt === null) {
        await repo.updateMembership(tx, membership.id, { categoryId: category.id });
      }
    }

    await writeAudit(
      tx,
      {
        action: "admin.user_category_staff_assigned",
        entityType: "user_category",
        entityId: category.id,
        after: { assignedUserCount: userIds.length },
      },
      auditMeta(ctx),
    );

    const staffCount = await repo.countMembershipsByCategory(tx, category.id);
    return toCategoryWire(category, staffCount);
  });
}

export async function listCategoryStaff(categoryId: string): Promise<StaffUserWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);
  const result = await listUsers({ categoryId, limit: 100 });
  return result.data;
}

/* ------------------------------------------------------------------- roles */

async function loadRole(tx: Tx, id: string): Promise<RoleWire> {
  const role = await repo.findRoleById(tx, id);
  if (role === null) throw new NotFoundError("Role");
  const [permissions, bindings] = await Promise.all([
    repo.listRolePermissions(tx, [id]),
    repo.listRoleBindings(tx, [id]),
  ]);
  return toRoleWire(
    role,
    permissions.flatMap((rp) => (rp.permission === null ? [] : [rp.permission.key])).sort(),
    bindings.length,
  );
}

export async function listRoles(): Promise<RoleWire[]> {
  const actor = requireActor();
  // Reading the role catalogue is harmless and is needed by the invite form, so
  // either administrative permission is accepted here. Mutations below require
  // `admin:manage_roles` specifically.
  assertAnyPermission(actor.permissions, P.ADMIN_MANAGE_ROLES, P.ADMIN_MANAGE_USERS);

  return withReadTransaction(async (tx) => {
    const roles = await repo.listRoles(tx, actor.facilityId);
    const ids = roles.map((role) => role.id);
    const [permissions, bindings] = await Promise.all([
      ids.length > 0 ? repo.listRolePermissions(tx, ids) : Promise.resolve([]),
      ids.length > 0 ? repo.listRoleBindings(tx, ids) : Promise.resolve([]),
    ]);
    const permMap = new Map<string, string[]>();
    for (const rp of permissions) {
      if (rp.permission === null) continue;
      const list = permMap.get(rp.roleId) ?? [];
      list.push(rp.permission.key);
      permMap.set(rp.roleId, list);
    }
    const countMap = new Map<string, number>();
    for (const binding of bindings) {
      countMap.set(binding.roleId, (countMap.get(binding.roleId) ?? 0) + 1);
    }
    return roles.map((role) =>
      toRoleWire(role, (permMap.get(role.id) ?? []).sort(), countMap.get(role.id) ?? 0),
    );
  });
}

export async function createRole(input: RoleBody, ctx: AdminRequestContext): Promise<RoleWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_ROLES);

  return withFacility(actor.facilityId, async (tx) => {
    if ((await repo.findRoleByKey(tx, actor.facilityId, input.key)) !== null) {
      throw new ConflictError("A role with that key already exists.", { details: { key: input.key } });
    }
    // A custom role may not shadow a built-in bundle's key.
    if ((await repo.findRoleByKey(tx, null, input.key)) !== null) {
      throw new ConflictError("That key is reserved by a built-in role.", { details: { key: input.key } });
    }
    const permissions = await resolvePermissions(tx, input.permissions);
    const row = await repo.createRole(tx, {
      id: newId(),
      facilityId: actor.facilityId,
      key: input.key,
      name: input.name,
      description: input.description ?? null,
    });
    await repo.replaceRolePermissions(tx, row.id, permissions.map((permission) => permission.id));
    await writeAudit(
      tx,
      {
        action: "admin.role_created",
        entityType: "role",
        entityId: row.id,
        after: { key: row.key, name: row.name, permissions: input.permissions },
      },
      auditMeta(ctx),
    );
    return toRoleWire(row, [...new Set(input.permissions)].sort(), 0);
  });
}

export async function updateRole(
  id: string,
  input: UpdateRoleInput,
  ctx: AdminRequestContext,
): Promise<RoleWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_ROLES);

  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findRoleById(tx, id);
    if (existing === null) throw new NotFoundError("Role");
    if (existing.isSystem || existing.facilityId !== actor.facilityId) {
      throw new ForbiddenError("Built-in roles cannot be edited. Create a copy instead.", {
        details: { roleId: id },
      });
    }

    const data: Prisma.RoleUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.description !== undefined) data.description = input.description;
    if (Object.keys(data).length > 0) await repo.updateRole(tx, id, data);

    if (input.permissions !== undefined) {
      const permissions = await resolvePermissions(tx, input.permissions);
      await repo.replaceRolePermissions(tx, id, permissions.map((permission) => permission.id));
      await writeAudit(
        tx,
        {
          action: "admin.role_permissions_changed",
          entityType: "role",
          entityId: id,
          after: { permissions: [...new Set(input.permissions)].sort() },
        },
        auditMeta(ctx),
      );
    }

    await writeAudit(
      tx,
      {
        action: "admin.role_updated",
        entityType: "role",
        entityId: id,
        before: { name: existing.name },
        after: { name: input.name ?? existing.name },
      },
      auditMeta(ctx),
    );

    return loadRole(tx, id);
  });
}

export async function setRolePermissions(
  id: string,
  permissions: string[],
  ctx: AdminRequestContext,
): Promise<RoleWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_ROLES);

  return withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findRoleById(tx, id);
    if (existing === null) throw new NotFoundError("Role");
    if (existing.isSystem || existing.facilityId !== actor.facilityId) {
      throw new ForbiddenError("Built-in roles cannot be edited. Create a copy instead.", {
        details: { roleId: id },
      });
    }
    const resolved = await resolvePermissions(tx, permissions);
    await repo.replaceRolePermissions(tx, id, resolved.map((permission) => permission.id));
    await writeAudit(
      tx,
      {
        action: "admin.role_permissions_changed",
        entityType: "role",
        entityId: id,
        after: { permissions: [...new Set(permissions)].sort() },
      },
      auditMeta(ctx),
    );
    return loadRole(tx, id);
  });
}

export async function deleteRole(id: string, ctx: AdminRequestContext): Promise<void> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_ROLES);

  await withFacility(actor.facilityId, async (tx) => {
    const existing = await repo.findRoleById(tx, id);
    if (existing === null) throw new NotFoundError("Role");
    if (existing.isSystem || existing.facilityId !== actor.facilityId) {
      throw new ForbiddenError("Built-in roles cannot be deleted.", { details: { roleId: id } });
    }
    const bindings = await repo.listRoleBindings(tx, [id]);
    if (bindings.length > 0) {
      throw new ConflictError("Reassign the staff holding this role before deleting it.", {
        details: { userCount: bindings.length },
      });
    }
    await repo.deleteRole(tx, id);
    await writeAudit(
      tx,
      { action: "admin.role_deleted", entityType: "role", entityId: id, before: { key: existing.key, name: existing.name } },
      auditMeta(ctx),
    );
  });
}

export async function listPermissions(): Promise<PermissionWire[]> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_ROLES);
  return withReadTransaction(async (tx) => {
    const rows = await repo.listPermissions(tx);
    return rows.map(toPermissionWire);
  });
}

/* ------------------------------------------------------------- invitations */

interface InvitationMetadata {
  facilityId: string;
  roleIds: string[];
  departmentId: string | null;
  categoryId: string | null;
  staffNumber: string | null;
}

function invitationMetadata(value: Prisma.JsonValue): InvitationMetadata {
  const record =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const facilityId = typeof record["facilityId"] === "string" ? record["facilityId"] : null;
  if (facilityId === null) {
    // A token without a facility cannot be scoped, so it is treated as unknown
    // rather than looked up globally.
    throw new NotFoundError("This invitation link is not valid.");
  }
  const roleIds = Array.isArray(record["roleIds"])
    ? record["roleIds"].filter((item): item is string => typeof item === "string")
    : [];
  return {
    facilityId,
    roleIds,
    departmentId: typeof record["departmentId"] === "string" ? record["departmentId"] : null,
    categoryId: typeof record["categoryId"] === "string" ? record["categoryId"] : null,
    staffNumber: typeof record["staffNumber"] === "string" ? record["staffNumber"] : null,
  };
}

/** Validates an invitation token, or throws the reason it cannot be used. */
async function loadInvitationToken(token: string) {
  const row = await prisma.verificationToken.findUnique({
    where: { tokenHash: tokenDigest(token) },
  });
  if (row === null || row.purpose !== "StaffInvitation") {
    throw new NotFoundError("This invitation link is not valid.");
  }
  if (row.consumedAt !== null) {
    throw new UnprocessableError("This invitation has already been used.", {
      details: { reason: "invitation_used" },
    });
  }
  if (row.expiresAt <= new Date()) {
    throw new UnprocessableError("This invitation has expired.", {
      details: { reason: "invitation_expired" },
    });
  }
  return row;
}

export async function previewInvitation(token: string): Promise<InvitationPreviewWire> {
  const row = await loadInvitationToken(token);
  const meta = invitationMetadata(row.metadata);

  return withFacility(meta.facilityId, async (tx) => {
    const user = await repo.findUserForAccept(tx, row.userId);
    if (user === null || user.deletedAt !== null) {
      throw new NotFoundError("This invitation link is not valid.");
    }
    const facility = await repo.findFacilityById(tx, meta.facilityId);
    if (facility === null) throw new NotFoundError("This invitation link is not valid.");
    const roles = meta.roleIds.length > 0 ? await repo.findRolesByIds(tx, meta.roleIds) : [];
    const department = meta.departmentId === null ? null : await repo.findDepartmentById(tx, meta.departmentId);
    const category = meta.categoryId === null ? null : await repo.findCategoryById(tx, meta.categoryId);
    return {
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      facilityName: facility.name,
      roles: roles.map((role) => role.name),
      departmentName: department?.name ?? null,
      categoryName: category?.name ?? null,
      expiresAt: row.expiresAt.toISOString(),
    };
  });
}

export async function acceptInvitation(
  token: string,
  input: AcceptInvitationInput,
  ctx: AdminRequestContext,
): Promise<InvitationAcceptedWire> {
  const row = await loadInvitationToken(token);
  const meta = invitationMetadata(row.metadata);

  const failures = checkPasswordPolicy(input.password);
  if (Object.keys(failures).length > 0) {
    throw new ValidationError("The password does not meet the policy.", {
      issues: Object.entries(failures).map(([field, message]) => ({ field, message })),
    });
  }

  const now = new Date();
  const user = await withFacility(meta.facilityId, async (tx) => {
    const account = await repo.findUserForAccept(tx, row.userId);
    if (account === null || account.deletedAt !== null) {
      throw new NotFoundError("This invitation link is not valid.");
    }
    if (await matchesPasswordHistory(input.password, account.passwordHistory)) {
      throw new ValidationError("Choose a password you have not used before.", {
        issues: [{ field: "password", message: "this password was used recently" }],
      });
    }

    const passwordHash = await hashPassword(input.password);
    const data: Prisma.UserUpdateInput = {
      passwordHash,
      passwordHistory: [passwordHash],
      passwordChangedAt: now,
      mustChangePassword: false,
      status: "Active",
      emailVerifiedAt: now,
      failedLoginCount: 0,
      lockedUntil: null,
    };
    if (input.firstName !== undefined) data.firstName = input.firstName;
    if (input.lastName !== undefined) data.lastName = input.lastName;
    if (input.title !== undefined) data.title = input.title;
    if (input.speciality !== undefined) data.speciality = input.speciality;
    await repo.updateUser(tx, account.id, data);

    const consumed = await repo.consumeToken(tx, row.id, now);
    if (consumed === 0) {
      // A concurrent accept won the race; the second one reports the same thing
      // as a link that was already used.
      throw new UnprocessableError("This invitation has already been used.", {
        details: { reason: "invitation_used" },
      });
    }

    await writeAudit(
      tx,
      {
        action: "admin.invitation_accepted",
        entityType: "user",
        entityId: account.id,
        // The public flow has no ambient actor; the invitee is the actor.
        actorId: account.id,
        actorEmail: account.email,
        after: { email: account.email },
      },
      auditMeta(ctx),
    );

    return account;
  });

  return { email: user.email, activated: true };
}

/* ------------------------------------------------------------- bulk registration */

export async function bulkRegisterUsers(
  input: BulkRegisterUsersInput,
  ctx: AdminRequestContext,
): Promise<BulkRegisterUsersResultWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  const results: BulkUserRowResult[] = [];
  let registeredCount = 0;
  let failedCount = 0;

  for (let i = 0; i < input.users.length; i++) {
    const item = input.users[i]!;
    const email = item.email.trim().toLowerCase();
    const fullName = `${item.firstName} ${item.lastName}`.trim();

    try {
      const now = new Date();
      const expiresAt = addDays(now, env.INVITATION_TTL_DAYS);

      const prepared = await withFacility(actor.facilityId, async (tx): Promise<PreparedInvitation> => {
        // Resolve department
        let department = null;
        if (item.departmentId) {
          department = await repo.findDepartmentById(tx, item.departmentId);
        } else if (item.departmentName) {
          const trimmed = item.departmentName.trim().toLowerCase();
          const allDepts = await repo.listDepartments(tx, actor.facilityId);
          department = allDepts.find(
            (d) => d.name.toLowerCase() === trimmed || (d.code && d.code.toLowerCase() === trimmed),
          ) ?? null;
        }

        if (!department || department.facilityId !== actor.facilityId) {
          throw new ValidationError(`Department not found for '${item.departmentName || item.departmentId || "unspecified"}'.`);
        }

        // Resolve roles
        let roleIds: string[] = [];
        if (item.roleIds && item.roleIds.length > 0) {
          roleIds = item.roleIds;
        } else if (item.roleNames && item.roleNames.length > 0) {
          const allRoles = await repo.listRoles(tx, actor.facilityId);
          const wantedNames = item.roleNames.map((r) => r.trim().toLowerCase());
          const matched = allRoles.filter((r) =>
            wantedNames.includes(r.name.toLowerCase()) || wantedNames.includes(r.key.toLowerCase()),
          );
          roleIds = matched.map((r) => r.id);
        }

        if (roleIds.length === 0) {
          throw new ValidationError("No valid roles assigned.");
        }

        const roles = await resolveRoles(tx, actor.facilityId, roleIds);

        // Resolve category
        let category = null;
        if (item.categoryId) {
          category = await repo.findCategoryById(tx, item.categoryId);
        } else if (item.categoryName) {
          const trimmedCat = item.categoryName.trim().toLowerCase();
          const allCats = await repo.listCategories(tx, actor.facilityId);
          category = allCats.find(
            (c) => c.name.toLowerCase() === trimmedCat || c.key.toLowerCase() === trimmedCat,
          ) ?? null;
        }

        // Staff number resolution
        let staffNumber = item.staffNumber?.trim() || null;
        if (!staffNumber) {
          const allocated = await allocateStaffId(tx, actor.facilityId, now);
          if (allocated) staffNumber = allocated;
        } else {
          const existingStaff = await repo.findMembershipByStaffNumber(tx, actor.facilityId, staffNumber);
          if (existingStaff) {
            throw new ConflictError(`Staff ID '${staffNumber}' is already allocated to another staff member.`);
          }
        }

        let user = await repo.findUserByEmail(tx, email);
        let createNew = false;
        if (user === null) {
          createNew = true;
          user = await repo.createUser(tx, {
            id: newId(),
            email,
            firstName: item.firstName,
            lastName: item.lastName,
            passwordHash: await hashPassword(randomToken(32)),
            title: item.title ?? null,
            speciality: item.speciality ?? null,
          });
        } else {
          const existing = await repo.findMembership(tx, actor.facilityId, user.id);
          if (existing !== null) {
            throw new ConflictError("This person is already a member of this facility.");
          }
          const patch: Prisma.UserUpdateInput = {};
          if (user.title === null && item.title !== undefined) patch.title = item.title;
          if (user.speciality === null && item.speciality !== undefined) patch.speciality = item.speciality;
          if (Object.keys(patch).length > 0) await repo.updateUser(tx, user.id, patch);
        }

        const existingMemberships = createNew ? 0 : await repo.countMembershipsForUser(tx, user.id);
        await repo.createMembership(tx, {
          id: newId(),
          userId: user.id,
          facilityId: actor.facilityId,
          departmentId: department.id,
          categoryId: category?.id ?? null,
          staffNumber,
          isDefault: existingMemberships === 0,
        });
        await repo.addUserRoles(tx, user.id, roles.map((role) => role.id));

        await repo.invalidateInvitations(tx, user.id, now);
        const token = randomToken();
        await repo.createToken(tx, {
          id: newId(),
          userId: user.id,
          purpose: "StaffInvitation",
          tokenHash: tokenDigest(token),
          expiresAt,
          metadata: {
            facilityId: actor.facilityId,
            roleIds: roles.map((role) => role.id),
            departmentId: department.id,
            categoryId: category?.id ?? null,
            staffNumber,
          },
        });

        const facility = await repo.findFacilityById(tx, actor.facilityId);
        return {
          userId: user.id,
          email: user.email,
          firstName: item.firstName,
          lastName: item.lastName,
          token,
          expiresAt,
          facilityName: facility?.name ?? "your facility",
          roleNames: roles.map((role) => role.name),
          departmentName: department.name,
          staffNumber,
        };
      });

      await deliverInvitation(prepared, actor.displayName, undefined);

      registeredCount++;
      results.push({
        index: i,
        email,
        name: fullName,
        success: true,
        userId: prepared.userId,
        staffNumber: prepared.staffNumber,
      });
    } catch (err: any) {
      failedCount++;
      results.push({
        index: i,
        email,
        name: fullName,
        success: false,
        error: err.message || "Failed to register user.",
      });
    }
  }

  await withFacility(actor.facilityId, async (tx) => {
    await writeAudit(
      tx,
      {
        action: "admin.facility_updated",
        entityType: "facility",
        entityId: actor.facilityId,
        after: {
          total: input.users.length,
          registeredCount,
          failedCount,
        },
      },
      auditMeta(ctx),
    );
  });

  return {
    total: input.users.length,
    registeredCount,
    failedCount,
    results,
  };
}

/* ------------------------------------------------------------- facility settings */

export async function getFacilitySettings(): Promise<FacilitySettingsWire> {
  const actor = requireActor();
  return withFacility(actor.facilityId, async (tx) => {
    const facility = await repo.findFacilityWithSettings(tx, actor.facilityId);
    if (!facility) throw new NotFoundError("Facility not found.");

    const settings = (facility.settings && typeof facility.settings === "object" ? facility.settings : {}) as Record<string, any>;
    const staffIdFormat = parseStaffIdFormat(settings);

    return {
      facility: {
        id: facility.id,
        name: facility.name,
        slug: facility.slug,
        phone: facility.phone,
        email: facility.email,
        timezone: facility.timezone,
        currency: facility.currency,
      },
      staffIdFormat,
      sampleStaffId: generateStaffId(staffIdFormat, staffIdFormat.nextNumber),
    };
  });
}

export async function updateFacilitySettings(
  input: UpdateSettingsInput,
  ctx: AdminRequestContext,
): Promise<FacilitySettingsWire> {
  const actor = requireActor();
  assertPermission(actor.permissions, P.ADMIN_MANAGE_USERS);

  return withFacility(actor.facilityId, async (tx) => {
    const facility = await repo.findFacilityWithSettings(tx, actor.facilityId);
    if (!facility) throw new NotFoundError("Facility not found.");

    const currentSettings = (facility.settings && typeof facility.settings === "object" ? facility.settings : {}) as Record<string, any>;
    const currentFormat = parseStaffIdFormat(currentSettings);

    const updatedFormat: StaffIdFormat = {
      enabled: input.staffIdFormat?.enabled ?? currentFormat.enabled,
      prefix: input.staffIdFormat?.prefix !== undefined ? input.staffIdFormat.prefix.trim().toUpperCase() : currentFormat.prefix,
      separator: input.staffIdFormat?.separator ?? currentFormat.separator,
      includeYear: input.staffIdFormat?.includeYear ?? currentFormat.includeYear,
      yearFormat: input.staffIdFormat?.yearFormat ?? currentFormat.yearFormat,
      padding: input.staffIdFormat?.padding ?? currentFormat.padding,
      nextNumber: input.staffIdFormat?.nextNumber ?? currentFormat.nextNumber,
    };

    const newSettings = {
      ...currentSettings,
      staffIdFormat: updatedFormat,
    };

    await repo.updateFacilitySettingsJson(tx, actor.facilityId, newSettings);

    await writeAudit(
      tx,
      {
        action: "admin.facility_updated",
        entityType: "facility",
        entityId: actor.facilityId,
        before: currentSettings,
        after: newSettings,
      },
      auditMeta(ctx),
    );

    return {
      facility: {
        id: facility.id,
        name: facility.name,
        slug: facility.slug,
        phone: facility.phone,
        email: facility.email,
        timezone: facility.timezone,
        currency: facility.currency,
      },
      staffIdFormat: updatedFormat,
      sampleStaffId: generateStaffId(updatedFormat, updatedFormat.nextNumber),
    };
  });
}
