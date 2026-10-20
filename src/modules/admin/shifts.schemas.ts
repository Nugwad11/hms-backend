import { z } from "zod";

export const shiftTypeEnum = z.enum(["morning", "afternoon", "night", "oncall"]);
export type ShiftTypeWire = z.infer<typeof shiftTypeEnum>;

export const shiftStatusEnum = z.enum(["scheduled", "on_duty", "completed", "swapped", "cancelled"]);
export type ShiftStatusWire = z.infer<typeof shiftStatusEnum>;

export const listShiftsQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  departmentId: z.string().uuid().optional(),
  userId: z.string().uuid().optional(),
  shiftType: shiftTypeEnum.optional(),
  status: shiftStatusEnum.optional(),
});
export type ListShiftsQuery = z.infer<typeof listShiftsQuerySchema>;

export const createShiftSchema = z.object({
  userId: z.string().uuid(),
  departmentId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  shiftType: shiftTypeEnum,
  startTime: z.string().min(1).max(32),
  endTime: z.string().min(1).max(32),
  station: z.string().min(1).max(128),
  status: shiftStatusEnum.default("scheduled"),
  notes: z.string().max(1000).optional(),
});
export type CreateShiftInput = z.infer<typeof createShiftSchema>;

export const updateShiftSchema = z.object({
  userId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  shiftType: shiftTypeEnum.optional(),
  startTime: z.string().min(1).max(32).optional(),
  endTime: z.string().min(1).max(32).optional(),
  station: z.string().min(1).max(128).optional(),
  status: shiftStatusEnum.optional(),
  notes: z.string().max(1000).nullable().optional(),
});
export type UpdateShiftInput = z.infer<typeof updateShiftSchema>;

export const shiftIdParam = z.object({
  id: z.string().uuid(),
});

export const onDutyQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  departmentId: z.string().uuid().optional(),
});
export type OnDutyQuery = z.infer<typeof onDutyQuerySchema>;

export interface ShiftWire {
  id: string;
  staffId: string;
  staffName: string;
  staffNumber: string | null;
  departmentId: string;
  departmentName: string;
  shiftType: ShiftTypeWire;
  date: string;
  startTime: string;
  endTime: string;
  station: string;
  status: ShiftStatusWire;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OnDutyStaffWire {
  shiftId: string;
  userId: string;
  name: string;
  email: string;
  staffNumber: string | null;
  departmentId: string;
  departmentName: string;
  shiftType: ShiftTypeWire;
  station: string;
  startTime: string;
  endTime: string;
  status: ShiftStatusWire;
}
