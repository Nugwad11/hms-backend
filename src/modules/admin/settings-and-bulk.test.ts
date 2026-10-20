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
