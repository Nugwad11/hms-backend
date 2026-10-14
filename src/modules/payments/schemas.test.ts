import { describe, expect, it } from "vitest";

import { recordPaymentSchema } from "./schemas.js";

const base = {
  amount: 150,
  method: "Cash",
};

describe("recordPaymentSchema", () => {
  it("accepts the legacy single-invoice payment form", () => {
    expect(recordPaymentSchema.safeParse({ ...base, invoiceId: "INV-2016-0001" }).success).toBe(true);
  });

  it("accepts a receipt allocated across several invoices", () => {
    expect(
      recordPaymentSchema.safeParse({
        ...base,
        allocations: [
          { invoiceId: "INV-2016-0001", amount: 100 },
          { invoiceId: "INV-2016-0002", amount: 50 },
        ],
      }).success,
    ).toBe(true);
  });

  it("requires exactly one allocation form", () => {
    expect(recordPaymentSchema.safeParse(base).success).toBe(false);
    expect(
      recordPaymentSchema.safeParse({
        ...base,
        invoiceId: "INV-2016-0001",
        allocations: [{ invoiceId: "INV-2016-0001", amount: 150 }],
      }).success,
    ).toBe(false);
  });

  it("rejects fractional kobo allocation values", () => {
    expect(
      recordPaymentSchema.safeParse({
        ...base,
        amount: 1.005,
        invoiceId: "INV-2016-0001",
      }).success,
    ).toBe(false);
  });

  it("rejects empty or oversized allocation arrays", () => {
    expect(recordPaymentSchema.safeParse({ ...base, allocations: [] }).success).toBe(false);
    expect(
      recordPaymentSchema.safeParse({
        ...base,
        allocations: Array.from({ length: 51 }, (_, index) => ({
          invoiceId: `INV-${index}`,
          amount: 1,
        })),
      }).success,
    ).toBe(false);
  });
});
