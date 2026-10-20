import { describe, expect, it } from "vitest";
import {
  shiftTypeEnum,
  shiftStatusEnum,
  createShiftSchema,
  updateShiftSchema,
  listShiftsQuerySchema,
} from "./shifts.schemas.js";

describe("Staff Shifts domain & schemas", () => {
  it("validates shift types", () => {
    expect(shiftTypeEnum.parse("morning")).toBe("morning");
    expect(shiftTypeEnum.parse("afternoon")).toBe("afternoon");
    expect(shiftTypeEnum.parse("night")).toBe("night");
    expect(shiftTypeEnum.parse("oncall")).toBe("oncall");
    expect(() => shiftTypeEnum.parse("weekend")).toThrow();
  });

  it("validates shift statuses", () => {
    expect(shiftStatusEnum.parse("scheduled")).toBe("scheduled");
    expect(shiftStatusEnum.parse("on_duty")).toBe("on_duty");
    expect(shiftStatusEnum.parse("completed")).toBe("completed");
    expect(shiftStatusEnum.parse("swapped")).toBe("swapped");
    expect(shiftStatusEnum.parse("cancelled")).toBe("cancelled");
  });

  it("validates create shift input", () => {
    const valid = createShiftSchema.parse({
      userId: "11111111-1111-4111-a111-111111111111",
      departmentId: "22222222-2222-4222-a222-222222222222",
      date: "2026-10-20",
      shiftType: "morning",
      startTime: "07:00",
      endTime: "15:00",
      station: "Trauma Resuscitation Bay",
      status: "on_duty",
      notes: "Attending Emergency Clinician",
    });

    expect(valid.userId).toBe("11111111-1111-4111-a111-111111111111");
    expect(valid.shiftType).toBe("morning");
    expect(valid.status).toBe("on_duty");
  });

  it("validates update shift input", () => {
    const valid = updateShiftSchema.parse({
      status: "completed",
      notes: "Shift handed over to Dr. Okonkwo",
    });

    expect(valid.status).toBe("completed");
    expect(valid.notes).toBe("Shift handed over to Dr. Okonkwo");
  });

  it("validates query parameters with date ranges", () => {
    const valid = listShiftsQuerySchema.parse({
      startDate: "2026-10-19",
      endDate: "2026-10-25",
      shiftType: "night",
    });

    expect(valid.startDate).toBe("2026-10-19");
    expect(valid.endDate).toBe("2026-10-25");
    expect(valid.shiftType).toBe("night");
  });
});
