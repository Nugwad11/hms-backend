/**
 * Physiotherapy service tests — wire mapping, the `physiotherapyId` business-id
 * `id`, the optional note, registration ordering, `?patient=` scoping and
 * tenant scoping for `GET /api/v1/physiotherapy`.
 *
 * These drive `src/modules/physiotherapy/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each row's
 * patient **before** matching, so the `{ patient: { emrId, deletedAt: null } }`
 * relation filter runs as it does in SQL and the assertions exercise the same
 * shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import {
  createPhysiotherapySession,
  deletePhysiotherapySession,
  listPhysiotherapySessions,
  updatePhysiotherapySession,
} from "./service.js";
import { db, fakePatient, fakePhysiotherapySession } from "../../test-support/fake-db.js";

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

/** The physiotherapy support cast: the seed patient, or more when scoping needs them. */
function seedPhysio(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* --------------------------------------------------- listPhysiotherapySessions */

describe("listPhysiotherapySessions", () => {
  it("maps a registration to the wire — business-id id, embedded patient and note", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(fakePhysiotherapySession());

    const rows = await inFacility(() => listPhysiotherapySessions({}));

    expect(rows).toEqual([
      {
        // The `PT/YY/MM/NNNN` business id — never the row UUID.
        id: "PT/16/05/0001",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        bookedAt: "2016-05-04T13:00:00.000Z",
        sessionsAvailable: 6,
        notes: "Post-operative knee ROM. Continue active quadriceps strengthening.",
      },
    ]);
  });

  it("omits notes when the session carries none — `?:` means absent, not null", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(fakePhysiotherapySession({ notes: null }));

    const rows = await inFacility(() => listPhysiotherapySessions({}));

    expect(rows[0]).not.toHaveProperty("notes");
  });

  it("returns registrations by business id (registration order), id breaking ties", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(
      fakePhysiotherapySession({ id: "phy-1", physiotherapyId: "PT/16/05/0002", sessionsAvailable: 1 }),
      fakePhysiotherapySession({ id: "phy-2", physiotherapyId: "PT/16/05/0001", sessionsAvailable: 2 }),
      // Same business id as phy-1: the row UUID (`phy-1` < `phy-3`) decides.
      fakePhysiotherapySession({ id: "phy-3", physiotherapyId: "PT/16/05/0002", sessionsAvailable: 3 }),
    );

    const rows = await inFacility(() => listPhysiotherapySessions({}));

    expect(rows.map((r) => r.id)).toEqual([
      "PT/16/05/0001",
      "PT/16/05/0002",
      "PT/16/05/0002",
    ]);
    // The tie between phy-1/phy-3 is broken by row UUID, so `sessionsAvailable`
    // comes back 2, 1, 3 — not the push order (1, 2, 3).
    expect(rows.map((r) => r.sessionsAvailable)).toEqual([2, 1, 3]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedPhysio([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.physiotherapySessions.push(
      fakePhysiotherapySession(),
      fakePhysiotherapySession({
        id: "phy-2",
        physiotherapyId: "PT/16/05/0002",
        patientId: P2,
      }),
    );

    const byEmr = await inFacility(() =>
      listPhysiotherapySessions({ patient: "EMR/16/05/0002" }),
    );
    const byUuid = await inFacility(() => listPhysiotherapySessions({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["PT/16/05/0002"]);
    expect(byUuid.map((r) => r.id)).toEqual(["PT/16/05/0002"]);
  });

  it("keeps a deleted patient's registrations off the list — the EMR branch requires a live patient", async () => {
    seedPhysio([fakePatient({ deletedAt: new Date("2016-06-01T00:00:00Z") })]);
    db.state.physiotherapySessions.push(fakePhysiotherapySession());

    const rows = await inFacility(() =>
      listPhysiotherapySessions({ patient: "EMR/16/05/0001" }),
    );

    expect(rows).toEqual([]);
  });

  it("keeps another facility's registrations off the list", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(
      fakePhysiotherapySession(),
      fakePhysiotherapySession({ id: "phy-2", physiotherapyId: "PT/16/05/0002", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listPhysiotherapySessions({}));

    expect(rows.map((r) => r.id)).toEqual(["PT/16/05/0001"]);
  });
});

/* ------------------------------------------------ physiotherapy mutations */

describe("physiotherapy mutations", () => {
  it("registers a new physiotherapy session plan for a patient", async () => {
    seedPhysio();

    const created = await inFacility(() =>
      createPhysiotherapySession({
        patient: "EMR/16/05/0001",
        sessionsAvailable: 8,
        notes: "Gait retraining following ankle fracture.",
      }),
    );

    expect(created.patientEmrId).toBe("EMR/16/05/0001");
    expect(created.sessionsAvailable).toBe(8);
    expect(created.notes).toBe("Gait retraining following ankle fracture.");
    expect(created.id).toMatch(/^PT\/\d{2}\/\d{2}\/\d{4}$/);
  });

  it("records a session attendance (deducts available session and increments used)", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(fakePhysiotherapySession({ physiotherapyId: "PT/16/05/0001", sessionsAvailable: 5 }));

    const updated = await inFacility(() =>
      updatePhysiotherapySession("PT/16/05/0001", {
        deductSession: true,
        sessionNote: "Session completed: Range of motion exercises.",
      }),
    );

    expect(updated.sessionsAvailable).toBe(4);
    expect(updated.sessionsUsed).toBe(1);
  });

  it("tops up / adds sessions to a physiotherapy plan", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(fakePhysiotherapySession({ physiotherapyId: "PT/16/05/0001", sessionsAvailable: 2 }));

    const updated = await inFacility(() =>
      updatePhysiotherapySession("PT/16/05/0001", {
        addSessions: 4,
      }),
    );

    expect(updated.sessionsAvailable).toBe(6);
  });

  it("discharges a patient with home programme (zeros sessions available)", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(fakePhysiotherapySession({ physiotherapyId: "PT/16/05/0001", sessionsAvailable: 3 }));

    const updated = await inFacility(() =>
      updatePhysiotherapySession("PT/16/05/0001", {
        discharge: true,
      }),
    );

    expect(updated.sessionsAvailable).toBe(0);
    expect(updated.outcome).toBe("Discharged with home programme");
    expect(updated.dischargedAt).toBeDefined();
  });

  it("deletes a physiotherapy registration", async () => {
    seedPhysio();
    db.state.physiotherapySessions.push(fakePhysiotherapySession({ physiotherapyId: "PT/16/05/0001" }));

    await inFacility(() => deletePhysiotherapySession("PT/16/05/0001"));
    const exists = db.state.physiotherapySessions.some((s) => s.physiotherapyId === "PT/16/05/0001");
    expect(exists).toBe(false);
  });
});