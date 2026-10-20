import { describe, expect, it } from "vitest";
import {
  bloodGroupEnum,
  bloodComponentEnum,
  registerBloodUnitSchema,
  createTransfusionRequestSchema,
  crossMatchSchema,
  issueTransfusionSchema,
} from "./schemas.js";

describe("Blood Bank domain & schemas", () => {
  it("validates all 8 ABO and Rh blood groups", () => {
    const validGroups = ["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"];
    for (const bg of validGroups) {
      expect(bloodGroupEnum.parse(bg)).toBe(bg);
    }
    expect(() => bloodGroupEnum.parse("C+")).toThrow();
  });

  it("validates blood components", () => {
    const validComponents = [
      "Whole Blood",
      "Packed Red Blood Cells (PRBC)",
      "Fresh Frozen Plasma (FFP)",
      "Platelets",
      "Cryoprecipitate",
    ];
    for (const c of validComponents) {
      expect(bloodComponentEnum.parse(c)).toBe(c);
    }
  });

  it("validates unit registration input", () => {
    const valid = registerBloodUnitSchema.parse({
      bagId: "BLD-2026-1001",
      bloodGroup: "O-",
      component: "Packed Red Blood Cells (PRBC)",
      volumeMl: 450,
      expiryDate: "2026-11-25",
      storageLocation: "Blood Bank Fridge 1 (Shelf A)",
      screeningStatus: "Cleared",
    });
    expect(valid.bagId).toBe("BLD-2026-1001");
    expect(valid.bloodGroup).toBe("O-");
    expect(valid.volumeMl).toBe(450);
  });

  it("validates transfusion request creation with cross-module links", () => {
    const valid = createTransfusionRequestSchema.parse({
      patientId: "11111111-1111-4111-a111-111111111111",
      admissionId: "22222222-2222-4222-a222-222222222222",
      encounterId: "33333333-3333-4333-a333-333333333333",
      bloodGroup: "A+",
      component: "Packed Red Blood Cells (PRBC)",
      unitsRequested: 2,
      priority: "STAT Emergency",
      reason: "Post-partum hemorrhage in theatre",
    });

    expect(valid.patientId).toBe("11111111-1111-4111-a111-111111111111");
    expect(valid.admissionId).toBe("22222222-2222-4222-a222-222222222222");
    expect(valid.priority).toBe("STAT Emergency");
    expect(valid.unitsRequested).toBe(2);
  });

  it("validates cross-match and unit issue workflows", () => {
    const crossMatch = crossMatchSchema.parse({
      crossMatchStatus: "Compatible (Ready)",
      unitIds: ["44444444-4444-4444-a444-444444444444"],
    });
    expect(crossMatch.crossMatchStatus).toBe("Compatible (Ready)");

    const issue = issueTransfusionSchema.parse({
      unitIds: ["44444444-4444-4444-a444-444444444444"],
      chargeFee: true,
      unitPrice: 15000,
    });
    expect(issue.unitIds).toHaveLength(1);
    expect(issue.chargeFee).toBe(true);
    expect(issue.unitPrice).toBe(15000);
  });
});
