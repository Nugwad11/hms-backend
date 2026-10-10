/**
 * Pharmacy service tests — wire mapping, business-id `id`, line items,
 * substitution bundling, the `/drugs` catalogue, ordering, `?patient=`
 * scoping and tenant scoping for `GET /api/v1/prescriptions` and
 * `GET /api/v1/drugs`.
 *
 * These drive `src/modules/pharmacy/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each
 * prescription's patient and resolves the nested `lines` sub-query **before**
 * matching, so the `{ patient: { emrId, deletedAt: null } }` relation filter
 * runs as it does in SQL and the assertions exercise the same shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listDrugs, listPrescriptions } from "./service.js";
import {
  db,
  fakeDrug,
  fakePatient,
  fakePrescription,
  fakePrescriptionLine,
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

/** The pharmacy support cast: the seed patient, or two when scoping needs one. */
function seedPharmacy(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* ---------------------------------------------------- listPrescriptions */

describe("listPrescriptions", () => {
  it("maps a prescription to the wire — business-id id, embedded patient, line items", async () => {
    seedPharmacy();
    db.state.prescriptions.push(fakePrescription());
    db.state.prescriptionLines.push(fakePrescriptionLine());

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows).toEqual([
      {
        // The `RX/YY/MM/NNNN` business id — never the row UUID.
        id: "RX/16/05/0401",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        businessUnit: "Main Pharmacy",
        writtenAt: "2016-05-04T09:18:00.000Z",
        writtenVia: "Encounter Chart/SOAP",
        state: "Open",
        lines: [
          {
            // The line's row UUID — `prescription_lines` has no business id.
            id: "pl-1",
            generic: "Furosemide",
            brand: "Lasix",
            strength: "40 mg",
            frequency: "12 hourly",
            dose: "40 mg",
            durationDays: 5,
            refillable: false,
          },
        ],
        origin: "Internal",
      },
    ]);
  });

  it("omits every optional field when its column is null — never null", async () => {
    seedPharmacy();
    db.state.prescriptions.push(fakePrescription());
    db.state.prescriptionLines.push(fakePrescriptionLine({ dose: null, note: null }));

    const rows = await inFacility(() => listPrescriptions({}));
    const prescription = rows[0]!;

    expect(prescription).not.toHaveProperty("formulary");
    expect(prescription).not.toHaveProperty("allergyAlert");
    expect(prescription).not.toHaveProperty("substitution");
    expect(prescription).not.toHaveProperty("dispensedAt");
    expect(prescription).not.toHaveProperty("cost");
    expect(prescription).not.toHaveProperty("outstandingBill");
    expect(prescription.lines[0]).not.toHaveProperty("dose");
    expect(prescription.lines[0]).not.toHaveProperty("note");
  });

  it("surfaces formulary, allergyAlert, dispensedAt, cost and outstandingBill when set", async () => {
    seedPharmacy();
    db.state.prescriptions.push(
      fakePrescription({
        state: "Completed",
        formulary: "Zenith Health Assurance",
        allergyAlert: "Sulfa drugs — Stevens-Johnson syndrome",
        dispensedAt: new Date("2016-05-04T10:00:00Z"),
        cost: 12350,
        outstandingBill: 0,
      }),
    );

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows[0]!.formulary).toBe("Zenith Health Assurance");
    expect(rows[0]!.allergyAlert).toBe("Sulfa drugs — Stevens-Johnson syndrome");
    expect(rows[0]!.dispensedAt).toBe("2016-05-04T10:00:00.000Z");
    expect(rows[0]!.cost).toBe(12350);
    expect(rows[0]!.outstandingBill).toBe(0);
  });

  it("surfaces the substitution bundle when all four columns are set", async () => {
    seedPharmacy();
    db.state.prescriptions.push(
      fakePrescription({
        state: "Substituted",
        substitutionFrom: "Glibenclamide 5 mg (Daonil)",
        substitutionTo: "Gliclazide 80 mg (Diamicron)",
        substitutionReason: "Drug unavailable",
        substitutedAt: new Date("2016-05-01T13:20:00Z"),
      }),
    );

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows[0]!.substitution).toEqual({
      from: "Glibenclamide 5 mg (Daonil)",
      to: "Gliclazide 80 mg (Diamicron)",
      reason: "Drug unavailable",
      at: "2016-05-01T13:20:00.000Z",
    });
  });

  it("drops a partial substitution bundle — never invents a member", async () => {
    seedPharmacy();
    db.state.prescriptions.push(
      fakePrescription({
        state: "Substituted",
        substitutionFrom: "Glibenclamide 5 mg (Daonil)",
        substitutionTo: "Gliclazide 80 mg (Diamicron)",
        substitutionReason: null,
        substitutedAt: new Date("2016-05-01T13:20:00Z"),
      }),
    );

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows[0]).not.toHaveProperty("substitution");
  });

  it("surfaces a line's note when recorded", async () => {
    seedPharmacy();
    db.state.prescriptions.push(fakePrescription());
    db.state.prescriptionLines.push(fakePrescriptionLine({ note: "Take with food" }));

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows[0]!.lines[0]!.note).toBe("Take with food");
  });

  it("returns lines in their configured order (sortOrder, id)", async () => {
    seedPharmacy();
    db.state.prescriptions.push(fakePrescription());
    db.state.prescriptionLines.push(
      fakePrescriptionLine({ id: "pl-b", generic: "Second", sortOrder: 1 }),
      fakePrescriptionLine({ id: "pl-a", generic: "First", sortOrder: 0 }),
    );

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows[0]!.lines.map((l) => l.generic)).toEqual(["First", "Second"]);
  });

  it("passes the contract's state and origin through verbatim", async () => {
    seedPharmacy();
    db.state.prescriptions.push(fakePrescription({ state: "Cancelled", origin: "External" }));

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows[0]!.state).toBe("Cancelled");
    expect(rows[0]!.origin).toBe("External");
  });

  it("returns prescriptions newest-first with id breaking ties (prescriptionsFor's order)", async () => {
    seedPharmacy();
    db.state.prescriptions.push(
      fakePrescription(),
      fakePrescription({
        id: "rx-2",
        prescriptionId: "RX/16/05/0405",
        writtenAt: new Date("2016-05-04T07:20:00Z"),
      }),
      // Same instant as rx-1: the row UUID decides, so the order is total.
      fakePrescription({
        id: "rx-3",
        prescriptionId: "RX/16/05/0404",
        writtenAt: new Date("2016-05-04T09:18:00Z"),
      }),
    );

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows.map((r) => r.id)).toEqual([
      "RX/16/05/0404",
      "RX/16/05/0401",
      "RX/16/05/0405",
    ]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedPharmacy([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.prescriptions.push(
      fakePrescription(),
      fakePrescription({
        id: "rx-2",
        prescriptionId: "RX/16/05/0405",
        patientId: P2,
        writtenAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const byEmr = await inFacility(() => listPrescriptions({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listPrescriptions({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["RX/16/05/0405"]);
    expect(byUuid.map((r) => r.id)).toEqual(["RX/16/05/0405"]);
  });

  it("excludes a deleted patient's prescriptions (EMR branch)", async () => {
    seedPharmacy();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.prescriptions.push(fakePrescription());

    const rows = await inFacility(() => listPrescriptions({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedPharmacy();
    db.state.prescriptions.push(
      fakePrescription(),
      fakePrescription({
        id: "rx-2",
        prescriptionId: "RX/16/05/0405",
        facilityId: "fac-2",
        writtenAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listPrescriptions({}));

    expect(rows.map((r) => r.id)).toEqual(["RX/16/05/0401"]);
  });
});

/* ------------------------------------------------------------ listDrugs */

describe("listDrugs", () => {
  it("maps an active drug to the catalogue wire — UUID id, Decimal unitPrice, optional form/formulary omitted", async () => {
    seedPharmacy();
    db.state.drugs.push(
      fakeDrug({ form: null, formulary: "Zenith Health Assurance", unitPrice: 250.5 }),
    );

    const rows = await inFacility(() => listDrugs());

    expect(rows).toEqual([
      {
        id: "drug-1",
        generic: "Furosemide",
        brand: "Lasix",
        strength: "40 mg",
        formulary: "Zenith Health Assurance",
        unit: "tab",
        packSize: 1,
        unitPrice: 250.5,
        requiresColdChain: false,
        controlled: false,
      },
    ]);
    expect(rows[0]).not.toHaveProperty("form");
  });

  it("lists the catalogue generic-first with id breaking ties", async () => {
    seedPharmacy();
    db.state.drugs.push(
      fakeDrug({ id: "drug-2", generic: "Amoxicillin", brand: "Amoxil", strength: "500 mg" }),
      fakeDrug(),
      fakeDrug({ id: "drug-3", generic: "Furosemide", brand: "Lasix", strength: "20 mg" }),
    );

    const rows = await inFacility(() => listDrugs());

    expect(rows.map((r) => `${r.generic} ${r.strength}`)).toEqual([
      "Amoxicillin 500 mg",
      "Furosemide 20 mg",
      "Furosemide 40 mg",
    ]);
  });

  it("leaves inactive drugs off the catalogue", async () => {
    seedPharmacy();
    db.state.drugs.push(
      fakeDrug(),
      fakeDrug({ id: "drug-2", generic: "Retired", active: false }),
    );

    const rows = await inFacility(() => listDrugs());

    expect(rows.map((r) => r.id)).toEqual(["drug-1"]);
  });

  it("is scoped to the ambient facility", async () => {
    seedPharmacy();
    db.state.drugs.push(
      fakeDrug(),
      fakeDrug({ id: "drug-2", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listDrugs());

    expect(rows.map((r) => r.id)).toEqual(["drug-1"]);
  });
});