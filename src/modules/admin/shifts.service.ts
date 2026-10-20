import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";

import { PERMISSIONS } from "../../config/constants.js";
import { assertPermission } from "../../platform/auth/rbac.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import { getContext, requireActor, runWithContext, type RequestContext } from "../../platform/db/request-context.js";
import { withTenantTransaction, type Tx } from "../../platform/db/transaction.js";
import { NotFoundError, ValidationError } from "../../platform/errors/index.js";
import type {
  CreateShiftInput,
  ListShiftsQuery,
  OnDutyQuery,
  OnDutyStaffWire,
  ShiftTypeWire,
  ShiftStatusWire,
  ShiftWire,
  UpdateShiftInput,
} from "./shifts.schemas.js";
import type { AdminRequestContext } from "./service.js";

function withFacility<T>(fn: (tx: Tx, facilityId: string) => Promise<T>): Promise<T> {
  const ambient = getContext();
  const actor = requireActor();
  const facilityId = actor.facilityId;
  const scoped: RequestContext = {
    requestId: ambient?.requestId ?? "n/a",
    startedAt: ambient?.startedAt ?? Date.now(),
    facilityId,
    ...(ambient?.tags === undefined ? {} : { tags: ambient.tags }),
    actor,
  };
  return runWithContext(scoped, () => withTenantTransaction((tx) => fn(tx, facilityId), { facilityId }));
}

function auditMeta(ctx: AdminRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    ...(ctx.ipAddress === null || ctx.ipAddress === undefined ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null || ctx.userAgent === undefined ? {} : { userAgent: ctx.userAgent }),
  };
}

export async function listShifts(query: ListShiftsQuery): Promise<ShiftWire[]> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.ADMIN_MANAGE_USERS);

    const where: Prisma.StaffShiftWhereInput = { facilityId };

    if (query.date) {
      where.date = new Date(query.date);
    } else if (query.startDate || query.endDate) {
      where.date = {};
      if (query.startDate) {
        where.date.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        where.date.lte = new Date(query.endDate);
      }
    }

    if (query.departmentId) where.departmentId = query.departmentId;
    if (query.userId) where.userId = query.userId;
    if (query.shiftType) where.shiftType = query.shiftType;
    if (query.status) where.status = query.status;

    const rows = await tx.staffShift.findMany({
      where,
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            title: true,
            email: true,
            facilities: {
              where: { facilityId },
              select: { staffNumber: true },
              take: 1,
            },
          },
        },
        department: {
          select: {
            id: true,
            name: true,
            code: true,
          },
        },
      },
    });

    return rows.map((r) => {
      const staffNumber = r.user.facilities[0]?.staffNumber ?? null;
      const staffName = r.user.title
        ? `${r.user.title} ${r.user.firstName} ${r.user.lastName}`
        : `${r.user.firstName} ${r.user.lastName}`;

      return {
        id: r.id,
        staffId: r.userId,
        staffName,
        staffNumber,
        departmentId: r.departmentId,
        departmentName: r.department.name,
        shiftType: r.shiftType as ShiftTypeWire,
        date: r.date.toISOString().slice(0, 10),
        startTime: r.startTime,
        endTime: r.endTime,
        station: r.station,
        status: r.status as ShiftStatusWire,
        notes: r.notes,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  });
}

export async function createShift(input: CreateShiftInput, ctx: AdminRequestContext): Promise<ShiftWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.ADMIN_MANAGE_USERS);

    // Verify user belongs to facility
    const userFac = await tx.userFacility.findUnique({
      where: {
        userId_facilityId: {
          userId: input.userId,
          facilityId,
        },
      },
      include: {
        user: true,
      },
    });

    if (!userFac || !userFac.active) {
      throw new ValidationError("User does not exist or is not active in this facility");
    }

    // Verify department belongs to facility
    const dept = await tx.department.findFirst({
      where: {
        id: input.departmentId,
        facilityId,
        active: true,
      },
    });

    if (!dept) {
      throw new ValidationError("Department does not exist or is not active in this facility");
    }

    const shiftId = crypto.randomUUID();
    const dateObj = new Date(input.date);

    const shift = await tx.staffShift.create({
      data: {
        id: shiftId,
        facilityId,
        userId: input.userId,
        departmentId: input.departmentId,
        date: dateObj,
        shiftType: input.shiftType,
        startTime: input.startTime,
        endTime: input.endTime,
        station: input.station,
        status: input.status ?? "scheduled",
        notes: input.notes ?? null,
      },
      include: {
        department: true,
      },
    });

    await writeAudit(
      tx,
      {
        action: "admin.shift_created",
        entityType: "staff_shift",
        entityId: shiftId,
        after: {
          userId: input.userId,
          departmentId: input.departmentId,
          date: input.date,
          shiftType: input.shiftType,
          status: input.status,
        },
      },
      auditMeta(ctx),
    );

    const staffName = userFac.user.title
      ? `${userFac.user.title} ${userFac.user.firstName} ${userFac.user.lastName}`
      : `${userFac.user.firstName} ${userFac.user.lastName}`;

    return {
      id: shift.id,
      staffId: shift.userId,
      staffName,
      staffNumber: userFac.staffNumber,
      departmentId: shift.departmentId,
      departmentName: shift.department.name,
      shiftType: shift.shiftType as ShiftTypeWire,
      date: shift.date.toISOString().slice(0, 10),
      startTime: shift.startTime,
      endTime: shift.endTime,
      station: shift.station,
      status: shift.status as ShiftStatusWire,
      notes: shift.notes,
      createdAt: shift.createdAt.toISOString(),
      updatedAt: shift.updatedAt.toISOString(),
    };
  });
}

export async function updateShift(id: string, input: UpdateShiftInput, ctx: AdminRequestContext): Promise<ShiftWire> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.ADMIN_MANAGE_USERS);

    const existing = await tx.staffShift.findFirst({
      where: { id, facilityId },
      include: {
        user: {
          include: {
            facilities: {
              where: { facilityId },
              take: 1,
            },
          },
        },
        department: true,
      },
    });

    if (!existing) {
      throw new NotFoundError("Shift not found");
    }

    const data: Prisma.StaffShiftUpdateInput = {};
    if (input.shiftType !== undefined) data.shiftType = input.shiftType;
    if (input.startTime !== undefined) data.startTime = input.startTime;
    if (input.endTime !== undefined) data.endTime = input.endTime;
    if (input.station !== undefined) data.station = input.station;
    if (input.status !== undefined) data.status = input.status;
    if (input.notes !== undefined) data.notes = input.notes;
    if (input.date !== undefined) data.date = new Date(input.date);

    if (input.departmentId !== undefined) {
      const dept = await tx.department.findFirst({
        where: { id: input.departmentId, facilityId, active: true },
      });
      if (!dept) throw new ValidationError("Invalid department");
      data.department = { connect: { id: input.departmentId } };
    }

    if (input.userId !== undefined) {
      const userFac = await tx.userFacility.findUnique({
        where: { userId_facilityId: { userId: input.userId, facilityId } },
      });
      if (!userFac || !userFac.active) throw new ValidationError("Invalid user");
      data.user = { connect: { id: input.userId } };
    }

    const updated = await tx.staffShift.update({
      where: { id },
      data,
      include: {
        user: {
          include: {
            facilities: {
              where: { facilityId },
              take: 1,
            },
          },
        },
        department: true,
      },
    });

    await writeAudit(
      tx,
      {
        action: "admin.shift_updated",
        entityType: "staff_shift",
        entityId: id,
        before: {
          shiftType: existing.shiftType,
          status: existing.status,
          date: existing.date,
        },
        after: {
          shiftType: updated.shiftType,
          status: updated.status,
          date: updated.date,
        },
      },
      auditMeta(ctx),
    );

    const staffName = updated.user.title
      ? `${updated.user.title} ${updated.user.firstName} ${updated.user.lastName}`
      : `${updated.user.firstName} ${updated.user.lastName}`;

    return {
      id: updated.id,
      staffId: updated.userId,
      staffName,
      staffNumber: updated.user.facilities[0]?.staffNumber ?? null,
      departmentId: updated.departmentId,
      departmentName: updated.department.name,
      shiftType: updated.shiftType as ShiftTypeWire,
      date: updated.date.toISOString().slice(0, 10),
      startTime: updated.startTime,
      endTime: updated.endTime,
      station: updated.station,
      status: updated.status as ShiftStatusWire,
      notes: updated.notes,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  });
}

export async function deleteShift(id: string, ctx: AdminRequestContext): Promise<void> {
  return withFacility(async (tx, facilityId) => {
    const actor = requireActor();
    assertPermission(actor.permissions, PERMISSIONS.ADMIN_MANAGE_USERS);

    const existing = await tx.staffShift.findFirst({
      where: { id, facilityId },
    });

    if (!existing) {
      throw new NotFoundError("Shift not found");
    }

    await tx.staffShift.delete({
      where: { id },
    });

    await writeAudit(
      tx,
      {
        action: "admin.shift_deleted",
        entityType: "staff_shift",
        entityId: id,
        before: {
          userId: existing.userId,
          departmentId: existing.departmentId,
          date: existing.date,
          shiftType: existing.shiftType,
        },
      },
      auditMeta(ctx),
    );
  });
}

/**
 * Cross-module interaction query: returns staff members scheduled or on duty for a given date/department.
 * Used by Appointments, Encounters, and Inpatient/Wards to check current clinician & nurse availability.
 */
export async function listOnDutyStaff(query: OnDutyQuery): Promise<OnDutyStaffWire[]> {
  return withFacility(async (tx, facilityId) => {
    const targetDate = query.date ? new Date(query.date) : new Date(new Date().toISOString().slice(0, 10));

    const where: Prisma.StaffShiftWhereInput = {
      facilityId,
      date: targetDate,
      status: { in: ["scheduled", "on_duty"] },
    };

    if (query.departmentId) {
      where.departmentId = query.departmentId;
    }

    const rows = await tx.staffShift.findMany({
      where,
      orderBy: { startTime: "asc" },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            title: true,
            email: true,
            facilities: {
              where: { facilityId },
              select: { staffNumber: true },
              take: 1,
            },
          },
        },
        department: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return rows.map((r) => {
      const name = r.user.title
        ? `${r.user.title} ${r.user.firstName} ${r.user.lastName}`
        : `${r.user.firstName} ${r.user.lastName}`;

      return {
        shiftId: r.id,
        userId: r.user.id,
        name,
        email: r.user.email,
        staffNumber: r.user.facilities[0]?.staffNumber ?? null,
        departmentId: r.departmentId,
        departmentName: r.department.name,
        shiftType: r.shiftType as ShiftTypeWire,
        station: r.station,
        startTime: r.startTime,
        endTime: r.endTime,
        status: r.status as ShiftStatusWire,
      };
    });
  });
}
