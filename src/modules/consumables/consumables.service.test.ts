/**
 * Consumables service tests — wire mapping, business-id `id`, the optional
 * quantity / batch / cancelReason drop-outs, newest-first ordering, `?patient=`
 * scoping and tenant scoping for `GET /api/v1/consumable-requests`.
 *
 * These drive `src/modules/consumables/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each row's
 * patient **before** matching, so the
 * `{ patient: { emrId, deletedAt: null } }` relation filter runs as it does in
 * SQL and the assertions exercise the same shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listConsumableRequests } from "./service.js";
import { db, fakeConsumableRequest, fakePatient } from "../../test-support/fake-db.js";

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

/** The consumables support cast: the seed patient, or two for scoping. */
function seedConsumables(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* ---------------------------------------------- listConsumableRequests */

describe("listConsumableRequests", () => {
  it("maps a request to the wire — business-id id and embedded patient", async () => {
    seedConsumables();
    db.state.consumableRequests.push(fakeConsumableRequest());

    const rows = await inFacility(() => listConsumableRequests({}));

    expect(rows).toEqual([
      {
        // The `NDC/YY/MM/NNNN` business id — never the row UUID.
        id: "NDC/16/05/0701",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        item: "Sterile gauze 10 x 10 cm",
        onCombo: false,
        businessUnit: "Accident and Emergency",
        state: "Open",
        requestedAt: "2016-05-04T08:35:00.000Z",
      },
    ]);
  });

  it("omits quantity, batch and cancelReason when their columns are null — never null", async () => {
    seedConsumables();
    db.state.consumableRequests.push(fakeConsumableRequest());

    const rows = await inFacility(() => listConsumableRequests({}));
    const request = rows[0]!;

    expect(request).not.toHaveProperty("quantity");
    expect(request).not.toHaveProperty("batch");
    expect(request).not.toHaveProperty("cancelReason");
  });

  it("carries quantity and batch once the request is filled", async () => {
    seedConsumables();
    db.state.consumableRequests.push(
      fakeConsumableRequest({ state: "Filled", quantity: 2, batch: "IVS-2291" }),
    );

    const rows = await inFacility(() => listConsumableRequests({}));

    expect(rows[0]!.state).toBe("Filled");
    expect(rows[0]!.quantity).toBe(2);
    expect(rows[0]!.batch).toBe("IVS-2291");
    expect(rows[0]).not.toHaveProperty("cancelReason");
  });

  it("carries the cancel reason on a cancelled request", async () => {
    seedConsumables();
    db.state.consumableRequests.push(
      fakeConsumableRequest({ state: "Cancelled", cancelReason: "Procedure cancelled" }),
    );

    const rows = await inFacility(() => listConsumableRequests({}));

    expect(rows[0]!.state).toBe("Cancelled");
    expect(rows[0]!.cancelReason).toBe("Procedure cancelled");
  });

  it("passes onCombo and state through verbatim", async () => {
    seedConsumables();
    db.state.consumableRequests.push(fakeConsumableRequest({ onCombo: true, state: "Completed" }));

    const rows = await inFacility(() => listConsumableRequests({}));

    expect(rows[0]!.onCombo).toBe(true);
    expect(rows[0]!.state).toBe("Completed");
  });

  it("returns requests newest-first with id breaking ties", async () => {
    seedConsumables();
    db.state.consumableRequests.push(
      fakeConsumableRequest(),
      fakeConsumableRequest({
        id: "cr-2",
        consumableRequestId: "NDC/16/05/0702",
        requestedAt: new Date("2016-05-04T07:10:00Z"),
      }),
      // Same instant as cr-1: the row UUID decides, so the order is total.
      fakeConsumableRequest({
        id: "cr-3",
        consumableRequestId: "NDC/16/05/0703",
        requestedAt: new Date("2016-05-04T08:35:00Z"),
      }),
    );

    const rows = await inFacility(() => listConsumableRequests({}));

    expect(rows.map((r) => r.id)).toEqual([
      "NDC/16/05/0703",
      "NDC/16/05/0701",
      "NDC/16/05/0702",
    ]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedConsumables([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.consumableRequests.push(
      fakeConsumableRequest(),
      fakeConsumableRequest({
        id: "cr-2",
        consumableRequestId: "NDC/16/05/0702",
        patientId: P2,
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const byEmr = await inFacility(() => listConsumableRequests({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listConsumableRequests({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["NDC/16/05/0702"]);
    expect(byUuid.map((r) => r.id)).toEqual(["NDC/16/05/0702"]);
  });

  it("excludes a deleted patient's requests (EMR branch)", async () => {
    seedConsumables();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.consumableRequests.push(fakeConsumableRequest());

    const rows = await inFacility(() => listConsumableRequests({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedConsumables();
    db.state.consumableRequests.push(
      fakeConsumableRequest(),
      fakeConsumableRequest({
        id: "cr-2",
        consumableRequestId: "NDC/16/05/0702",
        facilityId: "fac-2",
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );

    const rows = await inFacility(() => listConsumableRequests({}));

    expect(rows.map((r) => r.id)).toEqual(["NDC/16/05/0701"]);
  });
});