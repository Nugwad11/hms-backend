/**
 * Encounters service tests — wire mapping, ordering, `?patient=` scoping and
 * tenant scoping for `GET /api/v1/encounters`.
 *
 * These drive `src/modules/encounters/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches the three
 * relations (`patient`, `clinic`, `clinician`) before matching, so the
 * `?patient=` relation filter (`{ patient: { emrId, deletedAt: null } }`) runs
 * the same way it does in SQL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { listEncounters } from "./service.js";
import {
  db,
  fakeClinic,
  fakeEncounter,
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

/**
 * The encounter support cast: the clinic `cl-1`, a titled clinician `u-2`
 * (so the composed display name is exercised) and the given patients.
 */
function seedEncounters(patients = [fakePatient()]) {
  db.reset({
    users: [fakeUser(), fakeUser({ id: "u-2", firstName: "Aminu", lastName: "Okonkwo", title: "Dr." })],
    patients,
    clinics: [fakeClinic()],
  });
}

beforeEach(() => {
  db.reset();
});

/* -------------------------------------------------------------- wire mapping */

describe("listEncounters", () => {
  it("maps a checked-in encounter to the wire shape, with its current step", async () => {
    seedEncounters();
    db.state.encounters.push(fakeEncounter());

    const rows = await inFacility(() => listEncounters({}));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      id: "ENC/16/05/0041",
      patientEmrId: "EMR/16/05/0001",
      patientName: "Amara Okonkwo",
      clinic: "General Outpatient",
      clinician: "Dr. Aminu Okonkwo",
      type: "Follow up visit",
      state: "Checked in",
      scheduledAt: "2016-05-04T08:00:00.000Z",
      currentStep: 7,
      signedOff: false,
    });
    expect(rows[0]!.startedAt).toBeUndefined();
  });

  it("carries diagnosis and referral on a signed-off encounter, without currentStep", async () => {
    seedEncounters();
    db.state.encounters.push(
      fakeEncounter({
        id: "enc-2",
        encounterId: "ENC/16/05/0039",
        state: "Completed",
        scheduledAt: new Date("2016-05-03T08:30:00Z"),
        startedAt: new Date("2016-05-03T08:36:00Z"),
        concludedAt: new Date("2016-05-03T09:10:00Z"),
        currentStep: 11,
        signedOff: true,
        primaryDiagnosis: "Iron deficiency anaemia",
        referredTo: "To Another Facility",
        referredSpecialisation: "Haematology",
      }),
    );

    const rows = await inFacility(() => listEncounters({}));

    expect(rows[0]).toEqual({
      id: "ENC/16/05/0039",
      patientEmrId: "EMR/16/05/0001",
      patientName: "Amara Okonkwo",
      clinic: "General Outpatient",
      clinician: "Dr. Aminu Okonkwo",
      type: "Follow up visit",
      state: "Completed",
      scheduledAt: "2016-05-03T08:30:00.000Z",
      startedAt: "2016-05-03T08:36:00.000Z",
      concludedAt: "2016-05-03T09:10:00.000Z",
      signedOff: true,
      primaryDiagnosis: "Iron deficiency anaemia",
      referredTo: "To Another Facility",
      referredSpecialisation: "Haematology",
    });
    expect(rows[0]!.currentStep).toBeUndefined();
  });

  it("omits the chart fields for a scheduled encounter (step column defaults are not wired)", async () => {
    seedEncounters();
    db.state.encounters.push(
      fakeEncounter({ id: "enc-2", encounterId: "ENC/16/05/0044", state: "Scheduled", currentStep: 1 }),
    );

    const rows = await inFacility(() => listEncounters({}));

    expect(rows[0]).toEqual({
      id: "ENC/16/05/0044",
      patientEmrId: "EMR/16/05/0001",
      patientName: "Amara Okonkwo",
      clinic: "General Outpatient",
      clinician: "Dr. Aminu Okonkwo",
      type: "Follow up visit",
      state: "Scheduled",
      scheduledAt: "2016-05-04T08:00:00.000Z",
      signedOff: false,
    });
  });

  it("maps a null clinic and clinician as null, not an error", async () => {
    seedEncounters();
    db.state.encounters.push(
      fakeEncounter({ id: "enc-2", encounterId: "ENC/16/05/0042", clinicId: null, clinicianId: null }),
    );

    const rows = await inFacility(() => listEncounters({}));

    expect(rows[0]).toMatchObject({ id: "ENC/16/05/0042", clinic: null, clinician: null });
  });
});

/* ----------------------------------------------------------------- ordering */

describe("listEncounters ordering", () => {
  it("sorts open encounters first, most recent first within each group", async () => {
    seedEncounters();
    db.state.encounters.push(
      fakeEncounter({ id: "e1", encounterId: "ENC/16/05/0001", state: "Completed", scheduledAt: new Date("2016-05-02T09:00:00Z") }),
      fakeEncounter({ id: "e2", encounterId: "ENC/16/05/0002", state: "Checked in", scheduledAt: new Date("2016-05-04T11:00:00Z") }),
      fakeEncounter({ id: "e3", encounterId: "ENC/16/05/0003", state: "In progress", scheduledAt: new Date("2016-05-04T09:30:00Z") }),
      fakeEncounter({ id: "e4", encounterId: "ENC/16/05/0004", state: "Cancelled", scheduledAt: new Date("2016-05-03T09:00:00Z") }),
      fakeEncounter({ id: "e5", encounterId: "ENC/16/05/0005", state: "Scheduled", scheduledAt: new Date("2016-05-04T13:00:00Z") }),
    );

    const rows = await inFacility(() => listEncounters({}));

    expect(rows.map((r) => r.id)).toEqual([
      "ENC/16/05/0005", // Scheduled 13:00 — open, newest first
      "ENC/16/05/0002", // Checked in 11:00
      "ENC/16/05/0003", // In progress 09:30
      "ENC/16/05/0004", // Cancelled 05-03 — closed group after all open
      "ENC/16/05/0001", // Completed 05-02 — most recent first within closed
    ]);
  });

  it("keeps cancelled encounters on the list (the report renders all five states)", async () => {
    seedEncounters();
    db.state.encounters.push(
      fakeEncounter({ id: "e4", encounterId: "ENC/16/05/0046", state: "Cancelled" }),
    );

    const rows = await inFacility(() => listEncounters({}));

    expect(rows.map((r) => r.id)).toEqual(["ENC/16/05/0046"]);
  });
});

/* ------------------------------------------------------------- ?patient= */

describe("listEncounters patient scoping", () => {
  const p2Uuid = "00000000-0000-4000-8000-000000000002";

  it("filters by a patient's EMR id (ADR-004 EMR branch)", async () => {
    seedEncounters([fakePatient(), fakePatient({ id: p2Uuid, emrId: "EMR/16/05/0002" })]);
    db.state.encounters.push(
      fakeEncounter(),
      fakeEncounter({ id: "enc-2", encounterId: "ENC/16/05/0042", patientId: p2Uuid, scheduledAt: new Date("2016-05-04T09:00:00Z") }),
    );

    const rows = await inFacility(() => listEncounters({ patient: "EMR/16/05/0002" }));

    expect(rows.map((r) => r.id)).toEqual(["ENC/16/05/0042"]);
  });

  it("accepts a patient UUID (ADR-004 UUID branch)", async () => {
    seedEncounters([fakePatient({ id: p2Uuid, emrId: "EMR/16/05/0002" })]);
    db.state.encounters.push(fakeEncounter({ id: "enc-2", encounterId: "ENC/16/05/0042", patientId: p2Uuid }));

    const rows = await inFacility(() => listEncounters({ patient: p2Uuid }));

    expect(rows.map((r) => r.id)).toEqual(["ENC/16/05/0042"]);
  });

  it("excludes a deleted patient's encounters (EMR branch)", async () => {
    seedEncounters();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.encounters.push(fakeEncounter());

    const rows = await inFacility(() => listEncounters({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedEncounters();
    db.state.encounters.push(
      fakeEncounter(),
      fakeEncounter({ id: "enc-2", facilityId: "fac-2", encounterId: "ENC/99/99/0999" }),
    );

    const rows = await inFacility(() => listEncounters({}));

    expect(rows.map((r) => r.id)).toEqual(["ENC/16/05/0041"]);
  });
});