import { describe, expect, it } from "vitest";
import {
  generateStaffId,
  parseStaffIdFormat,
} from "./service.js";
import type { StaffIdFormat } from "./schemas.js";

describe("Staff ID generator", () => {
  it("formats standard Staff ID with prefix and padding", () => {
    const format: StaffIdFormat = {
      enabled: true,
      prefix: "STF",
      separator: "-",
      includeYear: false,
      yearFormat: "YYYY",
      padding: 4,
      nextNumber: 1,
    };

    expect(generateStaffId(format, 1)).toBe("STF-0001");
    expect(generateStaffId(format, 42)).toBe("STF-0042");
    expect(generateStaffId(format, 1000)).toBe("STF-1000");
  });

  it("formats Staff ID with year and slash separator", () => {
    const testDate = new Date("2026-05-15T10:00:00Z");
    const format: StaffIdFormat = {
      enabled: true,
      prefix: "MED",
      separator: "/",
      includeYear: true,
      yearFormat: "YYYY",
      padding: 5,
      nextNumber: 1,
    };

    expect(generateStaffId(format, 7, testDate)).toBe("MED/2026/00007");
  });

  it("formats Staff ID with 2-digit year", () => {
    const testDate = new Date("2026-05-15T10:00:00Z");
    const format: StaffIdFormat = {
      enabled: true,
      prefix: "EMP",
      separator: "-",
      includeYear: true,
      yearFormat: "YY",
      padding: 3,
      nextNumber: 1,
    };

    expect(generateStaffId(format, 8, testDate)).toBe("EMP-26-008");
  });

  it("formats Staff ID with no separator", () => {
    const format: StaffIdFormat = {
      enabled: true,
      prefix: "STF",
      separator: "none",
      includeYear: false,
      yearFormat: "YYYY",
      padding: 4,
      nextNumber: 1,
    };

    expect(generateStaffId(format, 12)).toBe("STF0012");
  });

  it("parses raw settings safely with defaults", () => {
    expect(parseStaffIdFormat({})).toEqual({
      enabled: true,
      prefix: "STF",
      separator: "-",
      includeYear: false,
      yearFormat: "YYYY",
      padding: 4,
      nextNumber: 1,
    });

    expect(
      parseStaffIdFormat({
        staffIdFormat: {
          enabled: false,
          prefix: "hospital",
          separator: ".",
          includeYear: true,
          yearFormat: "YY",
          padding: 6,
          nextNumber: 50,
        },
      }),
    ).toEqual({
      enabled: false,
      prefix: "HOSPITAL",
      separator: ".",
      includeYear: true,
      yearFormat: "YY",
      padding: 6,
      nextNumber: 50,
    });
  });
});

describe("Bulk department schema validation", () => {
  it("validates valid department rows", async () => {
    const { bulkCreateDepartmentsSchema } = await import("./schemas.js");
    const parsed = bulkCreateDepartmentsSchema.parse({
      departments: [
        { name: "Emergency", code: "EMERG", description: "ER Unit", active: true, sortOrder: 1 },
        { name: "Pediatrics", code: "PED" },
      ],
    });

    expect(parsed.departments).toHaveLength(2);
    expect(parsed.departments[0]?.name).toBe("Emergency");
    expect(parsed.departments[1]?.name).toBe("Pediatrics");
  });

  it("rejects empty names in department bulk upload", async () => {
    const { bulkCreateDepartmentsSchema } = await import("./schemas.js");
    expect(() =>
      bulkCreateDepartmentsSchema.parse({
        departments: [{ name: "" }],
      }),
    ).toThrow();
  });
});

describe("Bulk user categories schema validation", () => {
  it("validates valid category rows", async () => {
    const { bulkCreateCategoriesSchema } = await import("./schemas.js");
    const parsed = bulkCreateCategoriesSchema.parse({
      categories: [
        { name: "Consultant Physician", key: "consultant_physician", description: "Senior doctors", active: true, sortOrder: 1 },
        { name: "Staff Nurse" },
      ],
    });

    expect(parsed.categories).toHaveLength(2);
    expect(parsed.categories[0]?.name).toBe("Consultant Physician");
    expect(parsed.categories[0]?.key).toBe("consultant_physician");
    expect(parsed.categories[1]?.name).toBe("Staff Nurse");
  });

  it("rejects invalid keys in category bulk upload", async () => {
    const { bulkCreateCategoriesSchema } = await import("./schemas.js");
    expect(() =>
      bulkCreateCategoriesSchema.parse({
        categories: [{ name: "Nurse", key: "Invalid-Key!" }],
      }),
    ).toThrow();
  });
});
