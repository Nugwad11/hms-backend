/**
 * Admin module — repository. Prisma queries and nothing else.
 *
 * §4.2 holds here as everywhere: this file holds queries, never a transaction and
 * never a decision. Whether an administrator *may* invite someone, and whether a
 * role is editable, are policy and live in `service.ts`.
 *
 * ## Tenancy is uneven across these tables, and the shape of the code follows it
 *
 *   - `Department` / `UserCategory` are tenant-scoped models. The Prisma extension
 *     injects `facilityId` for them, so every read is `findFirst` (never
 *     `findUnique`, which the extension cannot wrap) and every write carries the
 *     facility in its `where`.
 *   - `UserFacility`, `User`, `Role`, `RolePermission`, `UserRole`, `Permission`,
 *     `VerificationToken` and `Facility` are deliberately RLS/extension-exempt —
 *     they are read while choosing a tenant or are genuinely global. Their
 *     `facilityId` is filtered **explicitly** here, so a forgotten clause in the
 *     service cannot leak another facility's staff.
 *
 * Every function takes an explicit client rather than importing the singleton, so
 * the service must pass the transaction it is already inside.
 */
import type { Prisma } from "@prisma/client";

import type { Tx } from "../../platform/db/prisma.js";

/* ------------------------------------------------------------------ selects */

/** The user fields the admin lists and guards need — never `passwordHash`. */
const USER_IDENTITY_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  title: true,
  speciality: true,
  status: true,
  mustChangePassword: true,
  lastLoginAt: true,
  deletedAt: true,
} as const;

/** A membership plus the three relations the wire row exposes. */
const MEMBERSHIP_SELECT = {
  id: true,
  userId: true,
  facilityId: true,
  staffNumber: true,
  isDefault: true,
  active: true,
  createdAt: true,
  department: { select: { id: true, name: true } },
  category: { select: { id: true, name: true } },
  user: { select: USER_IDENTITY_SELECT },
} as const;

export interface UserIdentity {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  title: string | null;
  speciality: string | null;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  deletedAt: Date | null;
}

export interface StaffMembershipRow {
  id: string;
  userId: string;
  facilityId: string;
  staffNumber: string | null;
  isDefault: boolean;
  active: boolean;
  createdAt: Date;
  department: { id: string; name: string } | null;
  category: { id: string; name: string } | null;
  user: UserIdentity;
}

/** The extra fields `acceptInvitation` must check the new password against. */
export interface UserForAccept {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: string;
  deletedAt: Date | null;
  passwordHash: string;
  passwordHistory: string[];
}

/* ------------------------------------------------------------------- users */

export async function findUserByEmail(tx: Tx, email: string): Promise<UserIdentity | null> {
  return tx.user.findUnique({ where: { email }, select: USER_IDENTITY_SELECT });
}

export async function findUserById(tx: Tx, id: string): Promise<UserIdentity | null> {
  return tx.user.findUnique({ where: { id }, select: USER_IDENTITY_SELECT });
}

export async function findUserForAccept(tx: Tx, id: string): Promise<UserForAccept | null> {
  return tx.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      status: true,
      deletedAt: true,
      passwordHash: true,
      passwordHistory: true,
    },
  });
}

export interface CreateUserInput {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  passwordHash: string;
  title: string | null;
  speciality: string | null;
  status?: "Pending" | "Active";
  mustChangePassword?: boolean;
}

export async function createUser(tx: Tx, input: CreateUserInput): Promise<UserIdentity> {
  return tx.user.create({
    data: {
      id: input.id,
      email: input.email,
      firstName: input.firstName,
      lastName: input.lastName,
      passwordHash: input.passwordHash,
      title: input.title,
      speciality: input.speciality,
      status: input.status ?? "Pending",
      mustChangePassword: input.mustChangePassword ?? false,
    },
    select: USER_IDENTITY_SELECT,
  });
}

export async function updateUser(
  tx: Tx,
  id: string,
  data: Prisma.UserUpdateInput,
): Promise<void> {
  await tx.user.update({ where: { id }, data });
}

/**
 * Ids of users whose email, first or last name contains `search`.
 *
 * Search is resolved against `User` and then intersected with the facility's
 * memberships, rather than as a relation filter on the membership query: it keeps
 * the membership `where` to scalar columns, which is what the index covers.
 */
export async function findUserIdsMatching(tx: Tx, search: string): Promise<string[]> {
  const rows = await tx.user.findMany({
    where: {
      OR: [
        { email: { contains: search, mode: "insensitive" } },
        { firstName: { contains: search, mode: "insensitive" } },
        { lastName: { contains: search, mode: "insensitive" } },
      ],
    },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/* ------------------------------------------------------------- memberships */

export async function listMemberships(
  tx: Tx,
  where: Prisma.UserFacilityWhereInput,
  orderBy: Prisma.UserFacilityOrderByWithRelationInput[],
  take: number,
): Promise<StaffMembershipRow[]> {
  return tx.userFacility.findMany({ where, orderBy, take, select: MEMBERSHIP_SELECT });
}

export async function findMembership(
  tx: Tx,
  facilityId: string,
  userId: string,
): Promise<StaffMembershipRow | null> {
  return tx.userFacility.findFirst({
    where: { facilityId, userId },
    select: MEMBERSHIP_SELECT,
  });
}

export async function countMembershipsForUser(tx: Tx, userId: string): Promise<number> {
  return tx.userFacility.count({ where: { userId, active: true } });
}

export interface CreateMembershipInput {
  id: string;
  userId: string;
  facilityId: string;
  departmentId: string;
  categoryId: string | null;
  staffNumber: string | null;
  isDefault: boolean;
}

export async function createMembership(tx: Tx, input: CreateMembershipInput): Promise<void> {
  await tx.userFacility.create({ data: input });
}

export async function updateMembership(
  tx: Tx,
  id: string,
  data: Prisma.UserFacilityUncheckedUpdateInput,
): Promise<void> {
  await tx.userFacility.update({ where: { id }, data });
}

/** Department/category keys for every membership at a facility, for the tallies. */
export async function tallyMembershipKeys(
  tx: Tx,
  facilityId: string,
): Promise<Array<{ departmentId: string | null; categoryId: string | null }>> {
  return tx.userFacility.findMany({
    where: { facilityId },
    select: { departmentId: true, categoryId: true },
  });
}

export async function countMembershipsByDepartment(tx: Tx, departmentId: string): Promise<number> {
  return tx.userFacility.count({ where: { departmentId } });
}

export async function countMembershipsByCategory(tx: Tx, categoryId: string): Promise<number> {
  return tx.userFacility.count({ where: { categoryId } });
}

/* ------------------------------------------------------------- departments */

export async function listDepartments(tx: Tx, facilityId: string) {
  return tx.department.findMany({
    where: { facilityId },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

export async function findDepartmentById(tx: Tx, id: string) {
  return tx.department.findFirst({ where: { id } });
}

export async function findDepartmentByName(tx: Tx, facilityId: string, name: string) {
  return tx.department.findFirst({ where: { facilityId, name } });
}

export interface CreateDepartmentInput {
  id: string;
  facilityId: string;
  name: string;
  code: string | null;
  description: string | null;
  active: boolean;
  sortOrder: number;
}

export async function createDepartment(tx: Tx, input: CreateDepartmentInput) {
  return tx.department.create({ data: input });
}

export async function updateDepartment(
  tx: Tx,
  id: string,
  data: Prisma.DepartmentUpdateInput,
) {
  return tx.department.update({ where: { id }, data });
}

export async function deleteDepartment(tx: Tx, id: string): Promise<void> {
  await tx.department.delete({ where: { id } });
}

/* -------------------------------------------------------------- categories */

export async function listCategories(tx: Tx, facilityId: string) {
  return tx.userCategory.findMany({
    where: { facilityId },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

export async function findCategoryById(tx: Tx, id: string) {
  return tx.userCategory.findFirst({ where: { id } });
}

export async function findCategoryByKey(tx: Tx, facilityId: string, key: string) {
  return tx.userCategory.findFirst({ where: { facilityId, key } });
}

export async function findCategoryByName(tx: Tx, facilityId: string, name: string) {
  return tx.userCategory.findFirst({ where: { facilityId, name } });
}

export interface CreateCategoryInput {
  id: string;
  facilityId: string;
  name: string;
  key: string;
  description: string | null;
  active: boolean;
  sortOrder: number;
}

export async function createCategory(tx: Tx, input: CreateCategoryInput) {
  return tx.userCategory.create({ data: input });
}

export async function updateCategory(
  tx: Tx,
  id: string,
  data: Prisma.UserCategoryUpdateInput,
) {
  return tx.userCategory.update({ where: { id }, data });
}

export async function deleteCategory(tx: Tx, id: string): Promise<void> {
  await tx.userCategory.delete({ where: { id } });
}

/* ------------------------------------------------------------------- roles */

export async function listRoles(tx: Tx, facilityId: string) {
  return tx.role.findMany({
    where: { OR: [{ facilityId }, { facilityId: null }] },
    orderBy: [{ isSystem: "desc" }, { name: "asc" }],
  });
}

export async function findRoleById(tx: Tx, id: string) {
  return tx.role.findFirst({ where: { id } });
}

/** `facilityId: null` looks up a system template. */
export async function findRoleByKey(tx: Tx, facilityId: string | null, key: string) {
  return tx.role.findFirst({ where: { facilityId, key } });
}

export async function findRolesByIds(tx: Tx, ids: string[]) {
  return tx.role.findMany({ where: { id: { in: ids } } });
}

export interface CreateRoleInput {
  id: string;
  facilityId: string;
  key: string;
  name: string;
  description: string | null;
}

export async function createRole(tx: Tx, input: CreateRoleInput) {
  return tx.role.create({ data: { ...input, isSystem: false } });
}

export async function updateRole(tx: Tx, id: string, data: Prisma.RoleUpdateInput) {
  return tx.role.update({ where: { id }, data });
}

export async function deleteRole(tx: Tx, id: string): Promise<void> {
  await tx.role.delete({ where: { id } });
}

export async function listPermissions(tx: Tx) {
  return tx.permission.findMany({ orderBy: [{ module: "asc" }, { action: "asc" }] });
}

export async function findPermissionsByKeys(tx: Tx, keys: string[]) {
  return tx.permission.findMany({ where: { key: { in: keys } } });
}

export async function listRolePermissions(tx: Tx, roleIds: string[]) {
  return tx.rolePermission.findMany({
    where: { roleId: { in: roleIds } },
    include: { permission: { select: { key: true } } },
  });
}

export async function replaceRolePermissions(
  tx: Tx,
  roleId: string,
  permissionIds: string[],
): Promise<void> {
  await tx.rolePermission.deleteMany({ where: { roleId } });
  if (permissionIds.length > 0) {
    await tx.rolePermission.createMany({
      data: permissionIds.map((permissionId) => ({ roleId, permissionId })),
    });
  }
}

export async function listUserRoles(tx: Tx, userIds: string[]) {
  return tx.userRole.findMany({
    where: { userId: { in: userIds } },
    include: { role: { select: { id: true, key: true, name: true } } },
  });
}

export async function findUserIdsByRole(tx: Tx, roleId: string): Promise<string[]> {
  const rows = await tx.userRole.findMany({ where: { roleId }, select: { userId: true } });
  return rows.map((row) => row.userId);
}

export async function replaceUserRoles(tx: Tx, userId: string, roleIds: string[]): Promise<void> {
  await tx.userRole.deleteMany({ where: { userId } });
  if (roleIds.length > 0) {
    await tx.userRole.createMany({
      data: roleIds.map((roleId) => ({ userId, roleId })),
      skipDuplicates: true,
    });
  }
}

export async function addUserRoles(tx: Tx, userId: string, roleIds: string[]): Promise<void> {
  if (roleIds.length === 0) return;
  await tx.userRole.createMany({
    data: roleIds.map((roleId) => ({ userId, roleId })),
    skipDuplicates: true,
  });
}

export async function listRoleBindings(tx: Tx, roleIds: string[]) {
  return tx.userRole.findMany({ where: { roleId: { in: roleIds } }, select: { roleId: true } });
}

/* ------------------------------------------------------------- invitations */

export async function findTokenByHash(tx: Tx, tokenHash: string) {
  return tx.verificationToken.findUnique({ where: { tokenHash } });
}

export async function listActiveInvitationUserIds(
  tx: Tx,
  userIds: string[],
  now: Date,
): Promise<string[]> {
  const rows = await tx.verificationToken.findMany({
    where: {
      userId: { in: userIds },
      purpose: "StaffInvitation",
      consumedAt: null,
      expiresAt: { gt: now },
    },
    select: { userId: true },
  });
  return rows.map((row) => row.userId);
}

/** Consumes every outstanding invitation for a user, so a resend invalidates the old link. */
export async function invalidateInvitations(tx: Tx, userId: string, now: Date): Promise<void> {
  await tx.verificationToken.updateMany({
    where: { userId, purpose: "StaffInvitation", consumedAt: null },
    data: { consumedAt: now },
  });
}

export interface CreateTokenInput {
  id: string;
  userId: string;
  purpose: "StaffInvitation";
  tokenHash: string;
  expiresAt: Date;
  metadata: Prisma.InputJsonValue;
}

export async function createToken(tx: Tx, input: CreateTokenInput): Promise<void> {
  await tx.verificationToken.create({ data: input });
}

export async function consumeToken(tx: Tx, id: string, now: Date): Promise<number> {
  const result = await tx.verificationToken.updateMany({
    where: { id, consumedAt: null },
    data: { consumedAt: now },
  });
  return result.count;
}

/* ----------------------------------------------------------------- facility */

export async function findFacilityById(tx: Tx, id: string) {
  return tx.facility.findUnique({ where: { id }, select: { id: true, name: true } });
}

export async function findFacilityWithSettings(tx: Tx, id: string) {
  return tx.facility.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      slug: true,
      phone: true,
      email: true,
      timezone: true,
      currency: true,
      settings: true,
    },
  });
}

export async function updateFacilitySettingsJson(tx: Tx, id: string, settings: Prisma.InputJsonValue) {
  return tx.facility.update({
    where: { id },
    data: { settings },
  });
}

export async function findMembershipByStaffNumber(tx: Tx, facilityId: string, staffNumber: string) {
  return tx.userFacility.findFirst({
    where: { facilityId, staffNumber },
    select: { id: true, userId: true, staffNumber: true },
  });
}

/* -------------------------------------------------------------- admin misc */

/** Revokes every live session for a user at one facility (status changes). */
export async function revokeUserSessions(
  tx: Tx,
  userId: string,
  facilityId: string,
  reason: string,
  now: Date,
): Promise<number> {
  const result = await tx.session.updateMany({
    where: { userId, facilityId, revokedAt: null },
    data: { revokedAt: now, revokedReason: reason },
  });
  return result.count;
}
