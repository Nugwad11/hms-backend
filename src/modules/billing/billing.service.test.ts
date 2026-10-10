/**
 * Billing service tests — wire mapping, `?tab=` / `?billingProfile=` /
 * `?patient=` scoping, ordering and tenant scoping for the three §1.2 read
 * surfaces (`/billing`, `/invoices`, `/claims`).
 *
 * These drive `src/modules/billing/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each row's
 * patient before matching (so the `{ patient: { emrId, deletedAt: null } }`
 * relation filter runs as it does in SQL) and honours each `orderBy`, so the
 * ordering assertions exercise the same shapes SQL would. Money columns are
 * stored as plain numbers, exactly as the `Decimal(18,2)` boundary expects.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listBillLines, listClaims, listInvoices } from "./service.js";
import {
  db,
  fakeBillLine,
  fakeClaim,
  fakeInvoice,
  fakePatient,
} from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

/** The facility-context wrapper every service call runs inside. */
function inFacility<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    { requestId: "test-request", startedAt: performance.now(), facilityId: "fac-1" },
    fn,
  );
}

/** The billing support cast: the seed patient, or two when scoping needs one. */
function seedBilling(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* ------------------------------------------------------------ listBillLines */

describe("listBillLines", () => {
  it("maps a charge to the seven-category BillLine wire with money as a number", async () => {
    seedBilling();
    db.state.billLines.push(fakeBillLine());

    const rows = await inFacility(() => listBillLines({}));

    expect(rows).toEqual([
      {
        // `bill_lines` has no business id (§1.6), so the row UUID ships.
        id: "bl-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        description: "Urine microscopy",
        category: "Lab",
        serviceCentre: "Central Laboratory",
        amount: 8500,
        orderedAt: "2016-05-04T08:14:00.000Z",
        billed: false,
      },
    ]);
  });

  it("keeps all seven categories available, not just the mock's three", async () => {
    seedBilling();
    db.state.billLines.push(
      fakeBillLine({ id: "bl-1", category: "Drug", description: "Ceftriaxone 1 g", amount: 12000 }),
      fakeBillLine({ id: "bl-2", category: "Nursing", description: "Dressing change", amount: 3000 }),
      fakeBillLine({ id: "bl-3", category: "Misc", description: "Utility charge", amount: 500 }),
    );

    const rows = await inFacility(() => listBillLines({}));

    // Same `orderedAt`, so the `id DESC` tiebreak orders `bl-3` → `bl-1`.
    expect(rows.map((r) => r.category)).toEqual(["Misc", "Nursing", "Drug"]);
  });

  it("omits a voided line — a row entered in error no longer stands", async () => {
    seedBilling();
    db.state.billLines.push(
      fakeBillLine(),
      fakeBillLine({
        id: "bl-2",
        orderedAt: new Date("2016-05-04T08:20:00Z"),
        voidedAt: new Date("2016-05-04T09:00:00Z"),
        voidReason: "Entered in error",
      }),
    );

    const rows = await inFacility(() => listBillLines({}));

    expect(rows.map((r) => r.id)).toEqual(["bl-1"]);
  });

  it("filters by tab when ?tab= is given, and returns every tab otherwise", async () => {
    seedBilling();
    db.state.billLines.push(
      fakeBillLine({ id: "bl-1", tab: "Unbilled" }),
      fakeBillLine({ id: "bl-2", tab: "Insurance Bills" }),
      fakeBillLine({ id: "bl-3", tab: "Packages" }),
    );

    const all = await inFacility(() => listBillLines({}));
    const insurance = await inFacility(() => listBillLines({ tab: "Insurance Bills" }));

    expect(all.map((r) => r.id)).toEqual(["bl-3", "bl-2", "bl-1"]);
    expect(insurance.map((r) => r.id)).toEqual(["bl-2"]);
  });

  it("orders charges newest-first (orderedAt DESC, id DESC)", async () => {
    seedBilling();
    db.state.billLines.push(
      fakeBillLine(),
      fakeBillLine({ id: "bl-2", orderedAt: new Date("2016-05-04T08:00:00Z") }),
      fakeBillLine({ id: "bl-3", orderedAt: new Date("2016-05-04T09:45:00Z") }),
    );

    const rows = await inFacility(() => listBillLines({}));

    expect(rows.map((r) => r.id)).toEqual(["bl-3", "bl-1", "bl-2"]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedBilling([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.billLines.push(
      fakeBillLine(),
      fakeBillLine({ id: "bl-2", patientId: P2, orderedAt: new Date("2016-05-04T08:00:00Z") }),
    );

    const byEmr = await inFacility(() => listBillLines({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listBillLines({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["bl-2"]);
    expect(byUuid.map((r) => r.id)).toEqual(["bl-2"]);
  });

  it("excludes a deleted patient's charges (EMR branch)", async () => {
    seedBilling();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.billLines.push(fakeBillLine());

    const rows = await inFacility(() => listBillLines({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedBilling();
    db.state.billLines.push(
      fakeBillLine(),
      fakeBillLine({ id: "bl-2", facilityId: "fac-2", orderedAt: new Date("2016-05-04T08:00:00Z") }),
    );

    const rows = await inFacility(() => listBillLines({}));

    expect(rows.map((r) => r.id)).toEqual(["bl-1"]);
  });
});

/* ------------------------------------------------------------- listInvoices */

describe("listInvoices", () => {
  it("maps an invoice to the real row shape — id is invoiceNumber, money is numeric", async () => {
    seedBilling();
    db.state.invoices.push(fakeInvoice());

    const rows = await inFacility(() => listInvoices({}));

    expect(rows).toEqual([
      {
        id: "INV-2016-0001",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        billingProfile: "Insurance",
        insurerName: "Zenith Health Assurance",
        policyNumber: "ZH/4471/88210",
        paCode: null,
        subtotal: 148250,
        discount: 0,
        vat: 0,
        total: 148250,
        amountPaid: 0,
        balance: 148250,
        issuedAt: "2016-05-04T10:00:00.000Z",
        voidedAt: null,
        voidReason: null,
      },
    ]);
  });

  it("surfaces a voided invoice with both void fields set (no state column)", async () => {
    seedBilling();
    db.state.invoices.push(
      fakeInvoice({
        id: "inv-2",
        invoiceNumber: "INV-2016-0002",
        billingProfile: "Private",
        insurerName: null,
        policyNumber: null,
        voidedAt: new Date("2016-05-05T09:00:00Z"),
        voidReason: "Raised in error",
      }),
    );

    const rows = await inFacility(() => listInvoices({}));

    expect(rows[0]).toMatchObject({
      id: "INV-2016-0002",
      billingProfile: "Private",
      insurerName: null,
      voidedAt: "2016-05-05T09:00:00.000Z",
      voidReason: "Raised in error",
    });
  });

  it("filters by billing profile when ?billingProfile= is given", async () => {
    seedBilling();
    db.state.invoices.push(
      fakeInvoice({ id: "inv-1", invoiceNumber: "INV-2016-0001", billingProfile: "Insurance" }),
      fakeInvoice({ id: "inv-2", invoiceNumber: "INV-2016-0002", billingProfile: "Private" }),
    );

    const rows = await inFacility(() => listInvoices({ billingProfile: "Private" }));

    expect(rows.map((r) => r.id)).toEqual(["INV-2016-0002"]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedBilling([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.invoices.push(
      fakeInvoice(),
      fakeInvoice({ id: "inv-2", invoiceNumber: "INV-2016-0002", patientId: P2 }),
    );

    const byEmr = await inFacility(() => listInvoices({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listInvoices({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["INV-2016-0002"]);
    expect(byUuid.map((r) => r.id)).toEqual(["INV-2016-0002"]);
  });

  it("is scoped to the ambient facility", async () => {
    seedBilling();
    db.state.invoices.push(
      fakeInvoice(),
      fakeInvoice({ id: "inv-2", invoiceNumber: "INV-2016-0002", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listInvoices({}));

    expect(rows.map((r) => r.id)).toEqual(["INV-2016-0001"]);
  });
});

/* --------------------------------------------------------------- listClaims */

describe("listClaims", () => {
  it("maps the exact Claim contract — insurer/lines rename, amount numeric", async () => {
    seedBilling();
    db.state.claims.push(fakeClaim());

    const rows = await inFacility(() => listClaims({}));

    expect(rows).toEqual([
      {
        // The `CLM/YY/MM/NNNN` business id (§1.6), not the row UUID.
        id: "CLM/16/05/0501",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        insurer: "Zenith Health Assurance",
        amount: 148250,
        state: "Draft",
        lines: 4,
        raisedAt: "2016-05-04T08:40:00.000Z",
      },
    ]);
    expect(rows[0]).not.toHaveProperty("paidAt");
    expect(rows[0]).not.toHaveProperty("paCode");
  });

  it("carries paidAt and paCode when set, omitting neither otherwise", async () => {
    seedBilling();
    db.state.claims.push(
      fakeClaim({
        id: "clm-2",
        claimId: "CLM/16/05/0503",
        state: "Paid",
        paidAt: new Date("2016-05-06T09:00:00Z"),
        paCode: "PA/ZH/884102",
      }),
    );

    const rows = await inFacility(() => listClaims({}));

    expect(rows[0]).toMatchObject({
      state: "Paid",
      paidAt: "2016-05-06T09:00:00.000Z",
      paCode: "PA/ZH/884102",
    });
  });

  it("passes a declined claim's state through verbatim (schema allows Rejected)", async () => {
    seedBilling();
    db.state.claims.push(fakeClaim({ state: "Rejected" }));

    const rows = await inFacility(() => listClaims({}));

    // The union in `lib/types.ts` lacks "Rejected", but discarding a real claim
    // would be worse than widening the wire — recorded in BUILD_STATUS.md.
    expect(rows[0]!.state).toBe("Rejected");
  });

  it("returns claims newest-first (raisedAt's own convention)", async () => {
    seedBilling();
    db.state.claims.push(
      fakeClaim(),
      fakeClaim({ id: "clm-2", claimId: "CLM/16/05/0502", raisedAt: new Date("2016-05-04T07:00:00Z") }),
      fakeClaim({ id: "clm-3", claimId: "CLM/16/05/0503", raisedAt: new Date("2016-05-04T11:00:00Z") }),
    );

    const rows = await inFacility(() => listClaims({}));

    expect(rows.map((r) => r.id)).toEqual(["CLM/16/05/0503", "CLM/16/05/0501", "CLM/16/05/0502"]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedBilling([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.claims.push(
      fakeClaim(),
      fakeClaim({ id: "clm-2", claimId: "CLM/16/05/0502", patientId: P2 }),
    );

    const byEmr = await inFacility(() => listClaims({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listClaims({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["CLM/16/05/0502"]);
    expect(byUuid.map((r) => r.id)).toEqual(["CLM/16/05/0502"]);
  });

  it("is scoped to the ambient facility", async () => {
    seedBilling();
    db.state.claims.push(
      fakeClaim(),
      fakeClaim({ id: "clm-2", claimId: "CLM/16/05/0502", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listClaims({}));

    expect(rows.map((r) => r.id)).toEqual(["CLM/16/05/0501"]);
  });
});