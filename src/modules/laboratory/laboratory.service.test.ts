/**
 * Laboratory service tests — wire mapping, business-id `id`, the specimen
 * bundle (batched taker lookup + its fallbacks), nested `result[]` handling,
 * ordering, `?patient=` scoping and tenant scoping for
 * `GET /api/v1/lab-requests`.
 *
 * These drive `src/modules/laboratory/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each
 * row's patient and resolves the nested `results` sub-query (honouring its
 * `voidedAt: null` filter and `createdAt` order) **before** matching, so the
 * `{ patient: { emrId, deletedAt: null } }` relation filter runs as it does
 * in SQL and the assertions exercise the same shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listLabRequests } from "./service.js";
import {
  db,
  fakeLabRequest,
  fakeLabResult,
  fakePatient,
  fakeUser,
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

/** The laboratory support cast: the seed patient, or two when scoping needs one. */
function seedLab(patients = [fakePatient()]) {
  db.reset({ patients });
}

/**
 * The mock's specimen taker (`"Lab. Tech. A. Ojo"`). The default lab row
 * points `specimenTakenById` at `u-3`, which is deliberately **not** part of
 * the default cast — a bare row exercises the raw-id fallback instead.
 */
function seedTaker() {
  db.state.users.push(
    fakeUser({ id: "u-3", title: "Lab. Tech.", firstName: "A.", lastName: "Ojo" }),
  );
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* --------------------------------------------------------- listLabRequests */

describe("listLabRequests", () => {
  it("maps a request to the wire — business-id id, embedded patient, specimen and result", async () => {
    seedLab();
    seedTaker();
    db.state.labRequests.push(fakeLabRequest());
    db.state.labResults.push(fakeLabResult());

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows).toEqual([
      {
        // The `LAB/YY/MM/NNNN` business id — never the row UUID.
        id: "LAB/16/05/0301",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        testName: "Fasting blood sugar",
        panel: "Diabetes panel",
        businessUnit: "Central Laboratory",
        orderedVia: "Chart/SOAP",
        requestedAt: "2016-05-04T09:34:00.000Z",
        state: "Awaiting approval",
        priority: "Urgent",
        specimen: {
          takenAt: "2016-05-04T09:41:00.000Z",
          takenBy: "Lab. Tech. A. Ojo",
        },
        receivedAt: "2016-05-04T09:50:00.000Z",
        result: [
          // Numeric column rendered as text: `String(11.4)`.
          {
            test: "Fasting blood sugar",
            value: "11.4",
            unit: "mmol/L",
            referenceRange: "3.9 – 5.5",
            flag: "Abnormal High",
          },
        ],
      },
    ]);
  });

  it("reports the raw taker id when the user no longer resolves — the collection still surfaces", async () => {
    seedLab();
    // No `u-3` in `users`: the batched lookup answers nothing.
    db.state.labRequests.push(fakeLabRequest());

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]!.specimen).toEqual({
      takenAt: "2016-05-04T09:41:00.000Z",
      takenBy: "u-3",
    });
  });

  it("omits the bundle when a collection has no taker id — `takenBy` is required in the contract", async () => {
    seedLab();
    db.state.labRequests.push(fakeLabRequest({ specimenTakenById: null }));

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]).not.toHaveProperty("specimen");
  });

  it("omits specimen until a collection is recorded", async () => {
    seedLab();
    db.state.labRequests.push(
      fakeLabRequest({ specimenTakenAt: null, specimenTakenById: null }),
    );

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]).not.toHaveProperty("specimen");
  });

  it("omits panel when the request was not a panel member", async () => {
    seedLab();
    db.state.labRequests.push(fakeLabRequest({ panelName: null }));

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]).not.toHaveProperty("panel");
  });

  it("omits result until one exists — never null", async () => {
    seedLab();
    db.state.labRequests.push(fakeLabRequest());

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]).not.toHaveProperty("result");
  });

  it("drops a voided result — a withdrawn result no longer stands", async () => {
    seedLab();
    db.state.labRequests.push(fakeLabRequest());
    db.state.labResults.push(
      fakeLabResult(),
      fakeLabResult({
        id: "lres-2",
        test: "HbA1c",
        valueNumeric: 9.2,
        unit: "%",
        voidedAt: new Date("2016-05-04T10:00:00Z"),
        voidReason: "Entered against the wrong request",
        createdAt: new Date("2016-05-04T09:46:00Z"),
      }),
    );

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]!.result).toHaveLength(1);
    expect(rows[0]!.result![0]!.test).toBe("Fasting blood sugar");
  });

  it("maps a textual result, rendering absent unit/range as empty strings and dropping an unset flag", async () => {
    seedLab();
    db.state.labRequests.push(fakeLabRequest());
    db.state.labResults.push(
      fakeLabResult({
        valueText: "Negative",
        valueNumeric: null,
        unit: null,
        referenceRange: null,
        flag: null,
      }),
    );

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]!.result).toEqual([
      // The contract types unit/referenceRange `string` — `""`, not null.
      { test: "Fasting blood sugar", value: "Negative", unit: "", referenceRange: "" },
    ]);
  });

  it("orders results as the lab entered them (createdAt ascending)", async () => {
    seedLab();
    db.state.labRequests.push(fakeLabRequest());
    db.state.labResults.push(
      fakeLabResult(),
      fakeLabResult({
        id: "lres-2",
        test: "HbA1c",
        valueNumeric: 9.2,
        unit: "%",
        createdAt: new Date("2016-05-04T09:40:00Z"),
      }),
    );

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows[0]!.result!.map((r) => r.test)).toEqual(["HbA1c", "Fasting blood sugar"]);
  });

  it("returns requests newest-first with id breaking ties (labsFor's order)", async () => {
    seedLab();
    db.state.labRequests.push(
      fakeLabRequest(),
      fakeLabRequest({
        id: "lr-2",
        labRequestId: "LAB/16/05/0302",
        requestedAt: new Date("2016-05-04T07:10:00Z"),
      }),
      // Same instant as lr-1: the row UUID decides, so the order is total.
      fakeLabRequest({
        id: "lr-3",
        labRequestId: "LAB/16/05/0303",
        requestedAt: new Date("2016-05-04T09:34:00Z"),
      }),
    );

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows.map((r) => r.id)).toEqual([
      "LAB/16/05/0303",
      "LAB/16/05/0301",
      "LAB/16/05/0302",
    ]);
  });

  it("passes the contract's state through verbatim — Open Request keeps its capital R", async () => {
    seedLab();
    db.state.labRequests.push(fakeLabRequest({ state: "Open Request" }));

    const rows = await inFacility(() => listLabRequests({}));

    // The lab page renders this string; the imaging module's "Open request"
    // (lowercase) is a different value and never crosses domains.
    expect(rows[0]!.state).toBe("Open Request");
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedLab([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.labRequests.push(
      fakeLabRequest(),
      fakeLabRequest({
        id: "lr-2",
        labRequestId: "LAB/16/05/0302",
        patientId: P2,
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const byEmr = await inFacility(() => listLabRequests({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listLabRequests({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["LAB/16/05/0302"]);
    expect(byUuid.map((r) => r.id)).toEqual(["LAB/16/05/0302"]);
  });

  it("excludes a deleted patient's requests (EMR branch)", async () => {
    seedLab();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.labRequests.push(fakeLabRequest());

    const rows = await inFacility(() => listLabRequests({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedLab();
    db.state.labRequests.push(
      fakeLabRequest(),
      fakeLabRequest({
        id: "lr-2",
        labRequestId: "LAB/16/05/0302",
        facilityId: "fac-2",
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listLabRequests({}));

    expect(rows.map((r) => r.id)).toEqual(["LAB/16/05/0301"]);
  });
});
