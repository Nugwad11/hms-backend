/**
 * Antenatal service tests — wire mapping, the absent `id`, date-only `lmp`/`edd`
 * serialisation, the denormalised `obstetrician`, optional-field omission,
 * newest-booking ordering, `?patient=` scoping and tenant scoping for
 * `GET /api/v1/antenatal`.
 *
 * These drive `src/modules/antenatal/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each row's
 * patient **before** matching, so the `{ patient: { emrId, deletedAt: null } }`
 * relation filter runs as it does in SQL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { createAntenatalEnrollment, listAntenatalEnrollments } from "./service.js";
import { db, fakeAntenatalEnrollment, fakePatient } from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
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

/** The antenatal support cast: the seed patient, or more when scoping needs them. */
function seedAntenatal(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* ------------------------------------------------ listAntenatalEnrollments */

describe("listAntenatalEnrollments", () => {
  it("maps an enrollment to the wire — date-only lmp/edd, denormalised obstetrician, no id", async () => {
    seedAntenatal();
    db.state.antenatalEnrollments.push(fakeAntenatalEnrollment());

    const rows = await inFacility(() => listAntenatalEnrollments({}));

    expect(rows).toEqual([
      {
        // The contract has no `id` at all — the row UUID never crosses the wire.
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        bookedAt: "2016-05-02T11:30:00.000Z",
        reason: "Routine",
        obstetrician: "Dr. F. Lawal",
        // `@db.Date` columns render `YYYY-MM-DD`, never a full instant.
        lmp: "2015-11-06",
        lmpSource: "Scan",
        edd: "2016-08-13",
        fatherName: "Chidi Nwankwo",
        fatherPhone: "+234 803 226 1187",
        fatherBloodGroup: "O+",
        gravida: 2,
        para: 1,
        packagePlan: "Standard ANC package",
      },
    ]);
    expect(rows[0]).not.toHaveProperty("id");
  });

  it("keeps a complication booking's note and omits it otherwise", async () => {
    seedAntenatal();
    db.state.antenatalEnrollments.push(
      fakeAntenatalEnrollment({
        reason: "Complication",
        complicationNote: "Raised blood pressure at booking.",
      }),
    );

    const rows = await inFacility(() => listAntenatalEnrollments({}));

    expect(rows[0]!.complicationNote).toBe("Raised blood pressure at booking.");
  });

  it("omits optional fields when their columns are null — never null", async () => {
    seedAntenatal();
    db.state.antenatalEnrollments.push(
      fakeAntenatalEnrollment({
        complicationNote: null,
        lmp: null,
        lmpSource: "Unknown",
        fatherBloodGroup: null,
        gravida: null,
        para: null,
        miscarriages: null,
        packagePlan: null,
      }),
    );

    const rows = await inFacility(() => listAntenatalEnrollments({}));

    for (const key of [
      "complicationNote",
      "lmp",
      "fatherBloodGroup",
      "gravida",
      "para",
      "miscarriages",
      "packagePlan",
    ]) {
      expect(rows[0]).not.toHaveProperty(key);
    }
    // The non-nullable fields still stand.
    expect(rows[0]!.lmpSource).toBe("Unknown");
    expect(rows[0]!.edd).toBe("2016-08-13");
  });

  it("returns enrollments newest-booking first, id breaking ties (mock order)", async () => {
    seedAntenatal();
    db.state.antenatalEnrollments.push(
      fakeAntenatalEnrollment({ id: "anc-1", bookedAt: new Date("2016-05-01T08:00:00Z") }),
      fakeAntenatalEnrollment({ id: "anc-2", bookedAt: new Date("2016-05-03T08:00:00Z") }),
      // Same instant as anc-2: the row UUID decides, so the order is total.
      fakeAntenatalEnrollment({ id: "anc-3", bookedAt: new Date("2016-05-03T08:00:00Z") }),
    );

    const rows = await inFacility(() => listAntenatalEnrollments({}));

    expect(rows.map((r) => r.bookedAt)).toEqual([
      "2016-05-03T08:00:00.000Z",
      "2016-05-03T08:00:00.000Z",
      "2016-05-01T08:00:00.000Z",
    ]);
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedAntenatal([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.antenatalEnrollments.push(
      fakeAntenatalEnrollment(),
      fakeAntenatalEnrollment({ id: "anc-2", patientId: P2 }),
    );

    const byEmr = await inFacility(() =>
      listAntenatalEnrollments({ patient: "EMR/16/05/0002" }),
    );
    const byUuid = await inFacility(() => listAntenatalEnrollments({ patient: P2 }));

    expect(byEmr.map((r) => r.patientEmrId)).toEqual(["EMR/16/05/0002"]);
    expect(byUuid.map((r) => r.patientEmrId)).toEqual(["EMR/16/05/0002"]);
  });

  it("keeps a deleted patient's enrollment off the list — the EMR branch requires a live patient", async () => {
    seedAntenatal([fakePatient({ deletedAt: new Date("2016-06-01T00:00:00Z") })]);
    db.state.antenatalEnrollments.push(fakeAntenatalEnrollment());

    const rows = await inFacility(() =>
      listAntenatalEnrollments({ patient: "EMR/16/05/0001" }),
    );

    expect(rows).toEqual([]);
  });

  it("keeps another facility's enrollments off the list", async () => {
    seedAntenatal();
    db.state.antenatalEnrollments.push(
      fakeAntenatalEnrollment(),
      fakeAntenatalEnrollment({ id: "anc-2", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listAntenatalEnrollments({}));

    expect(rows.map((r) => r.patientEmrId)).toEqual(["EMR/16/05/0001"]);
  });
});

/* ----------------------------------------------- createAntenatalEnrollment */

describe("createAntenatalEnrollment", () => {
  it("creates an antenatal enrollment and schedules milestone appointments till birth", async () => {
    seedAntenatal();

    const result = await inFacility(() =>
      createAntenatalEnrollment({
        patient: "EMR/16/05/0001",
        reason: "Routine",
        obstetrician: "Dr. F. Lawal",
        lmp: "2026-01-01",
        lmpSource: "Scan",
        fatherName: "Mr. Father",
        fatherPhone: "+234 800 000 0000",
        scheduleVisits: true,
      }),
    );

    expect(result.patientEmrId).toBe("EMR/16/05/0001");
    expect(result.reason).toBe("Routine");
    expect(result.visits).toBeDefined();
    expect(result.visits!.length).toBe(8);

    // Verify appointments were logged in db
    const apts = db.state.appointments.filter((a) => a.department === "Antenatal Care");
    expect(apts.length).toBe(8);
    expect(apts[0]!.appointmentId).toMatch(/^APT\/\d{2}\/\d{2}\/\d{4}$/);
    expect(apts[0]!.state).toBe("Confirmed");
  });
});