/**
 * Admin router — `POST|PATCH|PUT|GET /api/v1/admin/*`.
 *
 * Mounted inside the authenticated group, so `authenticate` + `requireTenant`
 * have already run and every handler below may assume an actor with a facility.
 * Each route still states its own permission: the group answers "are you signed
 * in?", the route answers "may *you* do this?" (ADR-005 layer one).
 *
 * Permissions are split along the two jobs an administrator does:
 *
 *   `admin:manage_users` — staff, departments, user categories, invitations
 *   `admin:manage_roles` — the role catalogue and its permission grants
 *
 * `GET /roles` accepts **either**: the invite form has to offer roles, and the
 * person sending invitations holds `manage_users`, not necessarily
 * `manage_roles`. Read-only role data is not a grant of authority; every
 * mutation below is `manage_roles` specifically.
 */
import { Router, type Request } from "express";

import { PERMISSIONS } from "../../../config/constants.js";
import { normaliseIp } from "../../../http/middleware/audit.js";
import { requireJsonBody } from "../../../http/middleware/not-found.js";
import {
  requireAnyPermission,
  requirePermission,
} from "../../../http/middleware/require-permission.js";
import { currentContext } from "../../../http/middleware/request-context.js";
import { validate } from "../../../http/middleware/validate.js";
import { created, noContent, ok, sendPaginated } from "../../../http/response.js";
import * as service from "../service.js";
import * as shiftsService from "../shifts.service.js";
import {
  createShiftSchema,
  listShiftsQuerySchema,
  onDutyQuerySchema,
  shiftIdParam,
  updateShiftSchema,
} from "../shifts.schemas.js";
import {
  assignStaffSchema,
  bulkCreateCategoriesSchema,
  bulkCreateDepartmentsSchema,
  bulkRegisterUsersSchema,
  categoryBodySchema,
  categoryIdParam,
  departmentBodySchema,
  departmentIdParam,
  inviteUserSchema,
  listUsersQuerySchema,
  roleBodySchema,
  roleIdParam,
  setRolePermissionsSchema,
  setUserRolesSchema,
  setUserStatusSchema,
  updateCategorySchema,
  updateDepartmentSchema,
  updateRoleSchema,
  updateSettingsSchema,
  updateUserSchema,
  userIdParam,
} from "../schemas.js";

/** The request facts the service records on the audit row. */
function facts(req: Request): service.AdminRequestContext {
  return service.contextFromRequest({
    requestId: currentContext()?.requestId ?? "n/a",
    ip: req.ip === undefined ? undefined : normaliseIp(req.ip),
    userAgent: req.get("user-agent"),
  });
}

export function adminRouter(): Router {
  const router = Router();

  /* ------------------------------------------------------------------ users */

  router.get(
    "/users",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    validate({ query: listUsersQuerySchema }),
    async (req, res) => {
      sendPaginated(res, await service.listUsers(listUsersQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/users/invitations",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: inviteUserSchema }),
    async (req, res) => {
      const result = await service.inviteUser(inviteUserSchema.parse(req.body), facts(req));
      created(res, result, `${req.baseUrl}/users/${result.userId}`);
    },
  );

  router.post(
    "/users/bulk",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: bulkRegisterUsersSchema }),
    async (req, res) => {
      const result = await service.bulkRegisterUsers(bulkRegisterUsersSchema.parse(req.body), facts(req));
      ok(res, result);
    },
  );

  router.post(
    "/users/:id/invitations",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: userIdParam }),
    async (req, res) => {
      const { id } = userIdParam.parse(req.params);
      ok(res, await service.resendInvitation(id, facts(req)));
    },
  );

  router.patch(
    "/users/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: userIdParam, body: updateUserSchema }),
    async (req, res) => {
      const { id } = userIdParam.parse(req.params);
      ok(res, await service.updateUser(id, updateUserSchema.parse(req.body), facts(req)));
    },
  );

  router.put(
    "/users/:id/roles",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: userIdParam, body: setUserRolesSchema }),
    async (req, res) => {
      const { id } = userIdParam.parse(req.params);
      ok(res, await service.setUserRoles(id, setUserRolesSchema.parse(req.body), facts(req)));
    },
  );

  router.put(
    "/users/:id/status",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: userIdParam, body: setUserStatusSchema }),
    async (req, res) => {
      const { id } = userIdParam.parse(req.params);
      ok(res, await service.setUserStatus(id, setUserStatusSchema.parse(req.body), facts(req)));
    },
  );

  /* ------------------------------------------------------------ departments */

  router.get(
    "/departments",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    async (_req, res) => {
      ok(res, await service.listDepartments());
    },
  );

  router.post(
    "/departments",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: departmentBodySchema }),
    async (req, res) => {
      const result = await service.createDepartment(departmentBodySchema.parse(req.body), facts(req));
      created(res, result, `${req.baseUrl}/departments/${result.id}`);
    },
  );

  router.post(
    "/departments/bulk",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: bulkCreateDepartmentsSchema }),
    async (req, res) => {
      const result = await service.bulkCreateDepartments(bulkCreateDepartmentsSchema.parse(req.body), facts(req));
      ok(res, result);
    },
  );

  router.patch(
    "/departments/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: departmentIdParam, body: updateDepartmentSchema }),
    async (req, res) => {
      const { id } = departmentIdParam.parse(req.params);
      ok(res, await service.updateDepartment(id, updateDepartmentSchema.parse(req.body), facts(req)));
    },
  );

  router.delete(
    "/departments/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    validate({ params: departmentIdParam }),
    async (req, res) => {
      const { id } = departmentIdParam.parse(req.params);
      await service.deleteDepartment(id, facts(req));
      noContent(res);
    },
  );

  router.get(
    "/departments/:id/staff",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    validate({ params: departmentIdParam }),
    async (req, res) => {
      const { id } = departmentIdParam.parse(req.params);
      ok(res, await service.listDepartmentStaff(id));
    },
  );

  router.post(
    "/departments/:id/staff",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: departmentIdParam, body: assignStaffSchema }),
    async (req, res) => {
      const { id } = departmentIdParam.parse(req.params);
      const { userIds } = assignStaffSchema.parse(req.body);
      ok(res, await service.assignStaffToDepartment(id, userIds, facts(req)));
    },
  );

  /* --------------------------------------------------------- user categories */

  router.get(
    "/user-categories",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    async (_req, res) => {
      ok(res, await service.listCategories());
    },
  );

  router.post(
    "/user-categories",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: categoryBodySchema }),
    async (req, res) => {
      const result = await service.createCategory(categoryBodySchema.parse(req.body), facts(req));
      created(res, result, `${req.baseUrl}/user-categories/${result.id}`);
    },
  );

  router.post(
    "/user-categories/bulk",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: bulkCreateCategoriesSchema }),
    async (req, res) => {
      const result = await service.bulkCreateCategories(bulkCreateCategoriesSchema.parse(req.body), facts(req));
      ok(res, result);
    },
  );

  router.patch(
    "/user-categories/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: categoryIdParam, body: updateCategorySchema }),
    async (req, res) => {
      const { id } = categoryIdParam.parse(req.params);
      ok(res, await service.updateCategory(id, updateCategorySchema.parse(req.body), facts(req)));
    },
  );

  router.delete(
    "/user-categories/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    validate({ params: categoryIdParam }),
    async (req, res) => {
      const { id } = categoryIdParam.parse(req.params);
      await service.deleteCategory(id, facts(req));
      noContent(res);
    },
  );

  router.get(
    "/user-categories/:id/staff",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    validate({ params: categoryIdParam }),
    async (req, res) => {
      const { id } = categoryIdParam.parse(req.params);
      ok(res, await service.listCategoryStaff(id));
    },
  );

  router.post(
    "/user-categories/:id/staff",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: categoryIdParam, body: assignStaffSchema }),
    async (req, res) => {
      const { id } = categoryIdParam.parse(req.params);
      const { userIds } = assignStaffSchema.parse(req.body);
      ok(res, await service.assignStaffToCategory(id, userIds, facts(req)));
    },
  );

  /* ------------------------------------------------------------------ roles */

  router.get(
    "/roles",
    // Either permission: the invite form needs roles; mutations need the stricter one.
    requireAnyPermission(PERMISSIONS.ADMIN_MANAGE_ROLES, PERMISSIONS.ADMIN_MANAGE_USERS),
    async (_req, res) => {
      ok(res, await service.listRoles());
    },
  );

  router.post(
    "/roles",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_ROLES),
    requireJsonBody,
    validate({ body: roleBodySchema }),
    async (req, res) => {
      const result = await service.createRole(roleBodySchema.parse(req.body), facts(req));
      created(res, result, `${req.baseUrl}/roles/${result.id}`);
    },
  );

  router.patch(
    "/roles/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_ROLES),
    requireJsonBody,
    validate({ params: roleIdParam, body: updateRoleSchema }),
    async (req, res) => {
      const { id } = roleIdParam.parse(req.params);
      ok(res, await service.updateRole(id, updateRoleSchema.parse(req.body), facts(req)));
    },
  );

  router.put(
    "/roles/:id/permissions",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_ROLES),
    requireJsonBody,
    validate({ params: roleIdParam, body: setRolePermissionsSchema }),
    async (req, res) => {
      const { id } = roleIdParam.parse(req.params);
      const { permissions } = setRolePermissionsSchema.parse(req.body);
      ok(res, await service.setRolePermissions(id, permissions, facts(req)));
    },
  );

  router.delete(
    "/roles/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_ROLES),
    validate({ params: roleIdParam }),
    async (req, res) => {
      const { id } = roleIdParam.parse(req.params);
      await service.deleteRole(id, facts(req));
      noContent(res);
    },
  );

  router.get(
    "/permissions",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_ROLES),
    async (_req, res) => {
      ok(res, await service.listPermissions());
    },
  );

  /* ------------------------------------------------------------- settings */

  router.get(
    "/settings",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    async (_req, res) => {
      ok(res, await service.getFacilitySettings());
    },
  );

  router.patch(
    "/settings",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: updateSettingsSchema }),
    async (req, res) => {
      ok(res, await service.updateFacilitySettings(updateSettingsSchema.parse(req.body), facts(req)));
    },
  );

  /* ------------------------------------------------------------- staff shifts */

  router.get(
    "/shifts",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    validate({ query: listShiftsQuerySchema }),
    async (req, res) => {
      ok(res, await shiftsService.listShifts(listShiftsQuerySchema.parse(req.query)));
    },
  );

  router.post(
    "/shifts",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ body: createShiftSchema }),
    async (req, res) => {
      created(res, await shiftsService.createShift(createShiftSchema.parse(req.body), facts(req)));
    },
  );

  router.patch(
    "/shifts/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    requireJsonBody,
    validate({ params: shiftIdParam, body: updateShiftSchema }),
    async (req, res) => {
      const { id } = shiftIdParam.parse(req.params);
      ok(res, await shiftsService.updateShift(id, updateShiftSchema.parse(req.body), facts(req)));
    },
  );

  router.delete(
    "/shifts/:id",
    requirePermission(PERMISSIONS.ADMIN_MANAGE_USERS),
    validate({ params: shiftIdParam }),
    async (req, res) => {
      const { id } = shiftIdParam.parse(req.params);
      await shiftsService.deleteShift(id, facts(req));
      noContent(res);
    },
  );

  /**
   * Cross-module interaction: query on-duty staff.
   * Accessible by Scheduling, Encounters, Inpatient, and Admin coordinators.
   */
  router.get(
    "/shifts/on-duty",
    requireAnyPermission(
      PERMISSIONS.ADMIN_MANAGE_USERS,
      PERMISSIONS.SCHEDULING_READ,
      PERMISSIONS.ENCOUNTERS_READ,
      PERMISSIONS.INPATIENT_READ,
      PERMISSIONS.DASHBOARD_READ,
    ),
    validate({ query: onDutyQuerySchema }),
    async (req, res) => {
      ok(res, await shiftsService.listOnDutyStaff(onDutyQuerySchema.parse(req.query)));
    },
  );

  return router;
}
