/**
 * Admin module — request and response schemas.
 *
 * Two rules carry over from the auth module:
 *
 *   1. **Bodies are `.strict()`.** An administrator typing `deparmentId` instead
 *      of `departmentId` gets a 422 naming the field, not a silently ignored
 *      assignment.
 *   2. **Nothing here names a database column.** These shapes are the wire
 *      contract; `repository.ts` maps them to Prisma.
 *
 * Queries are `.strip()` (an unknown filter key is dropped, not fatal) — the same
 * reasoning as `validate.ts`: a stale frontend build sending one extra parameter
 * must not 400 a list page.
 */
import { z } from "zod";

import { PAGINATION } from "../../config/constants.js";

/* ------------------------------------------------------------------ enums */

/** Mirrors the `UserStatus` Prisma enum. */
export const USER_STATUSES = ["Pending", "Active", "Suspended", "Disabled"] as const;
export type UserStatusValue = (typeof USER_STATUSES)[number];

/* ------------------------------------------------------------- pagination */

const limitField = z.coerce
  .number()
  .int()
  .min(1)
  .max(PAGINATION.MAX_PAGE_SIZE)
  .default(PAGINATION.DEFAULT_PAGE_SIZE);

/* ----------------------------------------------------------- user list */

/**
 * `GET /admin/users` — staff at the current facility (one row per `UserFacility`
 * membership, so a person who works at two facilities appears once per facility).
 *
 * `search` matches email, first or last name. The four structured filters are
 * each exact and combine with AND.
 */
export const listUsersQuerySchema = z
  .object({
    limit: limitField,
    cursor: z.string().min(1).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    status: z.enum(USER_STATUSES).optional(),
    departmentId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    roleId: z.uuid().optional(),
  })
  .strip();

export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

/* --------------------------------------------------------------- invite */

export const inviteUserSchema = z
  .object({
    email: z.string().trim().min(3).max(320).email(),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    title: z.string().trim().max(50).optional(),
    speciality: z.string().trim().max(120).optional(),
    staffNumber: z.string().trim().max(50).optional(),
    /** A user must belong to a department (product requirement). */
    departmentId: z.uuid(),
    categoryId: z.uuid().optional(),
    /** At least one role — an account with no role can do nothing. */
    roleIds: z.array(z.uuid()).min(1).max(20),
    /** Optional personal note included in the invitation email. */
    message: z.string().trim().max(500).optional(),
  })
  .strict();

export type InviteUserInput = z.infer<typeof inviteUserSchema>;

/* ------------------------------------------------------------- user edit */

export const updateUserSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    title: z.string().trim().max(50).nullable().optional(),
    speciality: z.string().trim().max(120).nullable().optional(),
    staffNumber: z.string().trim().max(50).nullable().optional(),
    departmentId: z.uuid().nullable().optional(),
    categoryId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

/* --------------------------------------------------------- roles on a user */

export const setUserRolesSchema = z
  .object({
    roleIds: z.array(z.uuid()).min(1).max(20),
  })
  .strict();

export type SetUserRolesInput = z.infer<typeof setUserRolesSchema>;

/* --------------------------------------------------------------- status */

export const setUserStatusSchema = z
  .object({
    status: z.enum(["Active", "Suspended", "Disabled"]),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export type SetUserStatusInput = z.infer<typeof setUserStatusSchema>;

/* ------------------------------------------------------------ departments */

export const departmentBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    code: z.string().trim().max(16).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export type DepartmentBody = z.infer<typeof departmentBodySchema>;

export const updateDepartmentSchema = departmentBodySchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateDepartmentInput = z.infer<typeof updateDepartmentSchema>;

export const assignStaffSchema = z
  .object({
    userIds: z.array(z.uuid()).min(1).max(500),
  })
  .strict();

export type AssignStaffInput = z.infer<typeof assignStaffSchema>;

/* -------------------------------------------------------- bulk departments */

export const bulkDepartmentItemSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    code: z.string().trim().max(16).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export type BulkDepartmentItem = z.infer<typeof bulkDepartmentItemSchema>;

export const bulkCreateDepartmentsSchema = z
  .object({
    departments: z.array(bulkDepartmentItemSchema).min(1).max(500),
  })
  .strict();

export type BulkCreateDepartmentsInput = z.infer<typeof bulkCreateDepartmentsSchema>;

export interface BulkDepartmentRowResult {
  index: number;
  name: string;
  code?: string | null | undefined;
  success: boolean;
  departmentId?: string;
  error?: string;
}

export interface BulkCreateDepartmentsResultWire {
  total: number;
  createdCount: number;
  failedCount: number;
  results: BulkDepartmentRowResult[];
}

/* ----------------------------------------------------------- categories */

/** `key` is optional on create; the service derives one from `name` if absent. */
export const categoryBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    key: z
      .string()
      .trim()
      .min(1)
      .max(48)
      .regex(/^[a-z][a-z0-9_]*$/, "must be lowercase letters, digits or underscores")
      .optional(),
    description: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export type CategoryBody = z.infer<typeof categoryBodySchema>;

export const bulkCategoryItemSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    key: z
      .string()
      .trim()
      .min(1)
      .max(48)
      .regex(/^[a-z][a-z0-9_]*$/, "must be lowercase letters, digits or underscores")
      .nullable()
      .optional(),
    description: z.string().trim().max(500).nullable().optional(),
    active: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
  })
  .strict();

export type BulkCategoryItem = z.infer<typeof bulkCategoryItemSchema>;

export const bulkCreateCategoriesSchema = z
  .object({
    categories: z.array(bulkCategoryItemSchema).min(1).max(500),
  })
  .strict();

export type BulkCreateCategoriesInput = z.infer<typeof bulkCreateCategoriesSchema>;

export interface BulkCategoryRowResult {
  index: number;
  name: string;
  key?: string | null | undefined;
  success: boolean;
  categoryId?: string;
  error?: string;
}

export interface BulkCreateCategoriesResultWire {
  total: number;
  createdCount: number;
  failedCount: number;
  results: BulkCategoryRowResult[];
}

export const updateCategorySchema = categoryBodySchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

/* ----------------------------------------------------------------- roles */

export const roleBodySchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(2)
      .max(48)
      .regex(/^[a-z][a-z0-9_]*$/, "must be lowercase letters, digits or underscores"),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    /** Permission keys; unknown ones are rejected by the service. */
    permissions: z.array(z.string().min(1).max(80)).max(500).default([]),
  })
  .strict();

export type RoleBody = z.infer<typeof roleBodySchema>;

/** `key` is immutable once created; only the label and permissions change. */
export const updateRoleSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    permissions: z.array(z.string().min(1).max(80)).max(500).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export const setRolePermissionsSchema = z
  .object({
    permissions: z.array(z.string().min(1).max(80)).max(500),
  })
  .strict();

export type SetRolePermissionsInput = z.infer<typeof setRolePermissionsSchema>;

/* ---------------------------------------------------------- invitations */

/** `POST /invitations/:token/accept` — the invitee sets their password. */
export const acceptInvitationSchema = z
  .object({
    password: z.string().min(1).max(1024),
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    title: z.string().trim().max(50).optional(),
    speciality: z.string().trim().max(120).optional(),
  })
  .strict();

export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

/* ------------------------------------------------------------- path params */

export const userIdParam = z.object({ id: z.uuid() }).strict();
export const departmentIdParam = z.object({ id: z.uuid() }).strict();
export const categoryIdParam = z.object({ id: z.uuid() }).strict();
export const roleIdParam = z.object({ id: z.uuid() }).strict();
/** Invitation tokens are opaque base64url strings, not UUIDs. */
export const invitationTokenParam = z.object({ token: z.string().min(16).max(200) }).strict();

/* --------------------------------------------------------- response shapes */

export interface RoleSummaryWire {
  id: string;
  key: string;
  name: string;
}

export interface DepartmentWire {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  active: boolean;
  sortOrder: number;
  staffCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserCategoryWire {
  id: string;
  name: string;
  key: string;
  description: string | null;
  active: boolean;
  sortOrder: number;
  staffCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface StaffUserWire {
  /** The global user id. */
  id: string;
  /** The membership row id at this facility. */
  membershipId: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  title: string | null;
  speciality: string | null;
  status: string;
  staffNumber: string | null;
  department: { id: string; name: string } | null;
  category: { id: string; name: string } | null;
  roles: RoleSummaryWire[];
  isDefault: boolean;
  active: boolean;
  /** True while a `StaffInvitation` token is live and unconsumed. */
  hasPendingInvitation: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface RoleWire {
  id: string;
  key: string;
  name: string;
  description: string | null;
  /** System templates are shared by every facility and cannot be edited here. */
  isSystem: boolean;
  facilityId: string | null;
  permissions: string[];
  userCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionWire {
  key: string;
  module: string;
  action: string;
  description: string | null;
  isPrivileged: boolean;
}

export interface InvitationPreviewWire {
  email: string;
  firstName: string;
  lastName: string;
  facilityName: string;
  roles: string[];
  departmentName: string | null;
  categoryName: string | null;
  expiresAt: string;
}

export interface InvitationAcceptedWire {
  email: string;
  activated: true;
}

export interface InvitationSentWire {
  userId: string;
  email: string;
  expiresAt?: string;
  emailStatus: "accepted" | "not_sent" | "failed";
  /** Returned once, only when a newly provisioned temporary credential was not emailed. */
  temporaryPassword?: string;
  staffNumber?: string | null | undefined;
}

/* --------------------------------------------------------------- settings */

export const staffIdSeparatorSchema = z.enum(["-", "/", ".", "none"]);
export type StaffIdSeparator = z.infer<typeof staffIdSeparatorSchema>;

export const staffIdFormatSchema = z.object({
  enabled: z.boolean().default(true),
  prefix: z.string().trim().min(1).max(20).default("STF"),
  separator: staffIdSeparatorSchema.default("-"),
  includeYear: z.boolean().default(false),
  yearFormat: z.enum(["YYYY", "YY"]).default("YYYY"),
  padding: z.number().int().min(3).max(8).default(4),
  nextNumber: z.number().int().min(1).default(1),
});

export type StaffIdFormat = z.infer<typeof staffIdFormatSchema>;

export const updateSettingsSchema = z
  .object({
    staffIdFormat: staffIdFormatSchema.partial().optional(),
  })
  .strict();

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

/* ------------------------------------------------------------- bulk users */

export const bulkUserItemSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    email: z.string().trim().min(3).max(320).email(),
    departmentId: z.string().uuid().optional(),
    departmentName: z.string().trim().optional(),
    roleIds: z.array(z.string().uuid()).optional(),
    roleNames: z.array(z.string().trim()).optional(),
    categoryId: z.string().uuid().optional(),
    categoryName: z.string().trim().optional(),
    title: z.string().trim().max(50).optional(),
    speciality: z.string().trim().max(120).optional(),
    staffNumber: z.string().trim().max(50).optional(),
  })
  .strict();

export type BulkUserItem = z.infer<typeof bulkUserItemSchema>;

export const bulkRegisterUsersSchema = z
  .object({
    users: z.array(bulkUserItemSchema).min(1).max(500),
  })
  .strict();

export type BulkRegisterUsersInput = z.infer<typeof bulkRegisterUsersSchema>;

export interface BulkUserRowResult {
  index: number;
  email: string;
  name: string;
  success: boolean;
  userId?: string;
  staffNumber?: string | null | undefined;
  error?: string;
}

export interface BulkRegisterUsersResultWire {
  total: number;
  registeredCount: number;
  failedCount: number;
  results: BulkUserRowResult[];
}

export interface FacilitySettingsWire {
  facility: {
    id: string;
    name: string;
    slug: string;
    phone: string | null;
    email: string | null;
    timezone: string;
    currency: string;
  };
  staffIdFormat: StaffIdFormat;
  sampleStaffId: string;
}
