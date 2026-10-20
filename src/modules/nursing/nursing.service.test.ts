/**
 * Nursing service tests — wire mapping, EWS derivation, ordering,
 * `?patient=` scoping and tenant scoping for the five §1.2 read surfaces
 * (`/vital-readings`, `/clinical-tasks`, `/mar`, `/fluid-balance`,
 * `/special-events`).
 *
 * These drive `src/modules/nursing/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. The fake attaches each row's
 * patient before matching (so the `{ patient: { emrId, deletedAt: null } }`
 * relation filter runs as it does in SQL — including resolving a ward-level
 * special event's relation to null), and honours each `orderBy`, so the
 * ordering assertions exercise the same shapes SQL would.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import {
  createClinicalTask,
  deleteClinicalTask,
  listClinicalTasks,
  listFluidEntries,
  listMarEntries,
  listSpecialEvents,
  listVitalReadings,
  updateClinicalTask,
} from "./service.js";
import {
  db,
  fakeClinicalTask,
  fakeFluidEntry,
  fakeMarEntry,
  fakePatient,
  fakeSpecialEvent,
  fakeVitalReading,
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

/** The nursing support cast: the seed patient, or two when scoping needs one. */
function seedNursing(patients = [fakePatient()]) {
  db.reset({ patients });
}

/** A second patient for `?patient=` scoping tests. */
const P2 = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  db.reset();
});

/* -------------------------------------------------------- listVitalReadings */

describe("listVitalReadings", () => {
  it("maps a reading to the wire, embedding patientName and deriving EWS", async () => {
    seedNursing();
    db.state.vitalReadings.push(fakeVitalReading());

    const rows = await inFacility(() => listVitalReadings({}));

    expect(rows).toEqual([
      {
        id: "vr-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        recordedAt: "2016-05-04T09:30:00.000Z",
        recordedBy: "N. Eze",
        respiratoryRate: 22,
        oxygenSaturation: 94,
        temperature: 37.4,
        systolic: 128,
        diastolic: 84,
        pulse: 96,
        avpu: "A",
        // ADR-013: computed on read from the reading above — never stored.
        ews: { score: 4, level: 1, label: "Medium risk" },
      },
    ]);
  });

  it("scores a critical reading as a clinical emergency", async () => {
    seedNursing();
    db.state.vitalReadings.push(
      fakeVitalReading({
        id: "vr-2",
        respiratoryRate: 28,
        oxygenSaturation: 88,
        temperature: 39.2,
        systolic: 84,
        diastolic: 54,
        pulse: 126,
        avpu: "V",
        recordedAt: new Date("2016-05-04T09:20:00Z"),
      }),
    );

    const rows = await inFacility(() => listVitalReadings({}));

    expect(rows[0]!.ews).toEqual({ score: 16, level: 3, label: "Clinical emergency" });
  });

  it("returns readings newest-first (vitalsFor's order)", async () => {
    seedNursing();
    db.state.vitalReadings.push(
      fakeVitalReading(),
      fakeVitalReading({ id: "vr-2", recordedAt: new Date("2016-05-04T05:30:00Z") }),
      fakeVitalReading({ id: "vr-3", recordedAt: new Date("2016-05-04T09:45:00Z") }),
    );

    const rows = await inFacility(() => listVitalReadings({}));

    expect(rows.map((r) => r.id)).toEqual(["vr-3", "vr-1", "vr-2"]);
  });

  it("omits a voided reading — a row entered in error no longer stands", async () => {
    seedNursing();
    db.state.vitalReadings.push(
      fakeVitalReading(),
      fakeVitalReading({
        id: "vr-2",
        recordedAt: new Date("2016-05-04T09:40:00Z"),
        voidedAt: new Date("2016-05-04T10:00:00Z"),
        voidReason: "Entered in error",
      }),
    );

    const rows = await inFacility(() => listVitalReadings({}));

    expect(rows.map((r) => r.id)).toEqual(["vr-1"]);
  });

  it("reports recordedBy as null when no name was captured", async () => {
    seedNursing();
    db.state.vitalReadings.push(fakeVitalReading({ recordedById: null, recordedByName: null }));

    const rows = await inFacility(() => listVitalReadings({}));

    expect(rows[0]!.recordedBy).toBeNull();
  });

  it("filters by a patient's EMR id and by their UUID (ADR-004)", async () => {
    seedNursing([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.vitalReadings.push(
      fakeVitalReading(),
      fakeVitalReading({ id: "vr-2", patientId: P2, recordedAt: new Date("2016-05-04T08:00:00Z") }),
    );

    const byEmr = await inFacility(() => listVitalReadings({ patient: "EMR/16/05/0002" }));
    const byUuid = await inFacility(() => listVitalReadings({ patient: P2 }));

    expect(byEmr.map((r) => r.id)).toEqual(["vr-2"]);
    expect(byUuid.map((r) => r.id)).toEqual(["vr-2"]);
  });

  it("excludes a deleted patient's readings (EMR branch)", async () => {
    seedNursing();
    db.state.patients[0]!.deletedAt = new Date();
    db.state.vitalReadings.push(fakeVitalReading());

    const rows = await inFacility(() => listVitalReadings({ patient: "EMR/16/05/0001" }));

    expect(rows).toEqual([]);
  });

  it("is scoped to the ambient facility", async () => {
    seedNursing();
    db.state.vitalReadings.push(
      fakeVitalReading(),
      fakeVitalReading({ id: "vr-2", facilityId: "fac-2", recordedAt: new Date("2016-05-04T08:00:00Z") }),
    );

    const rows = await inFacility(() => listVitalReadings({}));

    expect(rows.map((r) => r.id)).toEqual(["vr-1"]);
  });
});

/* -------------------------------------------------------- listClinicalTasks */

describe("listClinicalTasks", () => {
  it("maps the task — startTime comes from startsAt, patient embedded", async () => {
    seedNursing();
    db.state.clinicalTasks.push(fakeClinicalTask());

    const rows = await inFacility(() => listClinicalTasks({}));

    expect(rows).toEqual([
      {
        id: "ct-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        category: "Blood pressure",
        taskCount: 6,
        interval: "4 hourly",
        startTime: "2016-05-04T08:00:00.000Z",
        completedCount: 2,
        lastReading: "128/84",
        status: "Due",
      },
    ]);
  });

  it("omits lastReading until a reading exists (never null)", async () => {
    seedNursing();
    db.state.clinicalTasks.push(fakeClinicalTask({ lastReading: null }));

    const rows = await inFacility(() => listClinicalTasks({}));

    expect(rows[0]).not.toHaveProperty("lastReading");
  });

  it("sorts Overdue → Due → Completed, newest start first within each rank", async () => {
    seedNursing();
    db.state.clinicalTasks.push(
      // The repository's `startsAt DESC` is ct-1, ct-4, ct-2, ct-3; the stable
      // rank sort then lifts Overdue and leaves each group in that order.
      fakeClinicalTask(),
      fakeClinicalTask({ id: "ct-2", status: "Completed", startsAt: new Date("2016-05-04T06:00:00Z") }),
      fakeClinicalTask({ id: "ct-3", status: "Overdue", startsAt: new Date("2016-05-03T20:00:00Z") }),
      fakeClinicalTask({ id: "ct-4", status: "Due", startsAt: new Date("2016-05-04T07:00:00Z") }),
    );

    const rows = await inFacility(() => listClinicalTasks({}));

    expect(rows.map((r) => r.id)).toEqual(["ct-3", "ct-1", "ct-4", "ct-2"]);
  });

  it("is scoped to the ambient facility", async () => {
    seedNursing();
    db.state.clinicalTasks.push(
      fakeClinicalTask(),
      fakeClinicalTask({ id: "ct-2", facilityId: "fac-2" }),
    );

    const rows = await inFacility(() => listClinicalTasks({}));

    expect(rows.map((r) => r.id)).toEqual(["ct-1"]);
  });
});

/* ---------------------------------------------------- clinical task mutations */

describe("clinical task mutations", () => {
  it("schedules a new clinical task for a patient", async () => {
    seedNursing();
    const task = await inFacility(() =>
      createClinicalTask({
        patient: "EMR/16/05/0001",
        category: "Blood pressure",
        taskCount: 4,
        interval: "4 hourly",
        intervalMinutes: 240,
        status: "Due",
      }),
    );

    expect(task.patientEmrId).toBe("EMR/16/05/0001");
    expect(task.category).toBe("Blood pressure");
    expect(task.taskCount).toBe(4);
    expect(task.completedCount).toBe(0);
    expect(task.status).toBe("Due");
  });

  it("updates clinical task progress, reading, and automatically completes when count reached", async () => {
    seedNursing();
    db.state.clinicalTasks.push(fakeClinicalTask({ id: "ct-1", taskCount: 2, completedCount: 1 }));

    const updated = await inFacility(() =>
      updateClinicalTask("ct-1", {
        incrementCompleted: true,
        lastReading: "120/80 mmHg",
      }),
    );

    expect(updated.completedCount).toBe(2);
    expect(updated.lastReading).toBe("120/80 mmHg");
    expect(updated.status).toBe("Completed");
  });

  it("deletes a scheduled clinical task", async () => {
    seedNursing();
    db.state.clinicalTasks.push(fakeClinicalTask({ id: "ct-to-delete" }));

    await inFacility(() => deleteClinicalTask("ct-to-delete"));
    const exists = db.state.clinicalTasks.some((t) => t.id === "ct-to-delete");
    expect(exists).toBe(false);
  });
});

/* ------------------------------------------------------------- listMarEntries */

describe("listMarEntries", () => {
  it("maps an administered dose — strength, dose and no comment", async () => {
    seedNursing();
    db.state.marEntries.push(
      fakeMarEntry({
        status: "Administered",
        doseGiven: "40 mg",
        administeredAt: new Date("2016-05-04T09:02:00Z"),
        administeredById: "u-2",
        timesGiven: 2,
      }),
    );

    const rows = await inFacility(() => listMarEntries({}));

    expect(rows).toEqual([
      {
        id: "mar-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        drug: "Furosemide",
        strength: "40 mg",
        frequency: "12 hourly",
        route: "IV",
        dueAt: "2016-05-04T09:00:00.000Z",
        status: "Administered",
        doseGiven: "40 mg",
        prn: false,
        timesGiven: 2,
      },
    ]);
    expect(rows[0]).not.toHaveProperty("comment");
  });

  it("carries the not-administered reason as comment, omitting it otherwise", async () => {
    seedNursing();
    db.state.marEntries.push(
      fakeMarEntry({ status: "Not administered", notAdministeredReason: "Nil by mouth for theatre list" }),
      fakeMarEntry({ id: "mar-2", dueAt: new Date("2016-05-04T21:00:00Z") }),
    );

    const rows = await inFacility(() => listMarEntries({}));

    expect(rows[0]).toMatchObject({
      status: "Not administered",
      comment: "Nil by mouth for theatre list",
    });
    expect(rows[1]).not.toHaveProperty("comment");
  });

  it("keeps strength null as null — the column is nullable, the contract is not", async () => {
    seedNursing();
    db.state.marEntries.push(fakeMarEntry({ strength: null }));

    const rows = await inFacility(() => listMarEntries({}));

    expect(rows[0]!.strength).toBeNull();
  });

  it("orders doses by dueAt ascending (marFor's order)", async () => {
    seedNursing();
    db.state.marEntries.push(
      fakeMarEntry(),
      fakeMarEntry({ id: "mar-2", dueAt: new Date("2016-05-04T06:00:00Z") }),
      fakeMarEntry({ id: "mar-3", dueAt: new Date("2016-05-04T12:00:00Z") }),
    );

    const rows = await inFacility(() => listMarEntries({}));

    expect(rows.map((r) => r.id)).toEqual(["mar-2", "mar-1", "mar-3"]);
  });

  it("is scoped to the ambient facility", async () => {
    seedNursing();
    db.state.marEntries.push(
      fakeMarEntry(),
      fakeMarEntry({ id: "mar-2", facilityId: "fac-2", dueAt: new Date("2016-05-04T06:00:00Z") }),
    );

    const rows = await inFacility(() => listMarEntries({}));

    expect(rows.map((r) => r.id)).toEqual(["mar-1"]);
  });
});

/* ---------------------------------------------------------- listFluidEntries */

describe("listFluidEntries", () => {
  it("maps the entry with §1.2's patient embed (the contract type has neither)", async () => {
    seedNursing();
    db.state.fluidEntries.push(fakeFluidEntry());

    const rows = await inFacility(() => listFluidEntries({}));

    expect(rows).toEqual([
      {
        id: "fe-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        direction: "Input",
        route: "IV",
        volumeMl: 500,
        recordedAt: "2016-05-04T07:30:00.000Z",
        recordedBy: "N. Eze",
      },
    ]);
  });

  it("reports recordedBy as null when no name was captured", async () => {
    seedNursing();
    db.state.fluidEntries.push(fakeFluidEntry({ recordedById: null, recordedByName: null }));

    const rows = await inFacility(() => listFluidEntries({}));

    expect(rows[0]!.recordedBy).toBeNull();
  });

  it("orders the chart chronologically (fluidsFor's order)", async () => {
    seedNursing();
    db.state.fluidEntries.push(
      fakeFluidEntry(), // 07:30 input
      fakeFluidEntry({ id: "fe-2", direction: "Output", route: "Urine", volumeMl: 900, recordedAt: new Date("2016-05-04T09:00:00Z") }),
      fakeFluidEntry({ id: "fe-3", route: "Oral", volumeMl: 200, recordedAt: new Date("2016-05-04T08:15:00Z") }),
    );

    const rows = await inFacility(() => listFluidEntries({}));

    expect(rows.map((r) => r.id)).toEqual(["fe-1", "fe-3", "fe-2"]);
  });

  it("filters by a patient's EMR id", async () => {
    seedNursing([fakePatient(), fakePatient({ id: P2, emrId: "EMR/16/05/0002" })]);
    db.state.fluidEntries.push(
      fakeFluidEntry(),
      fakeFluidEntry({ id: "fe-2", patientId: P2, recordedAt: new Date("2016-05-04T08:00:00Z") }),
    );

    const rows = await inFacility(() => listFluidEntries({ patient: "EMR/16/05/0002" }));

    expect(rows.map((r) => r.id)).toEqual(["fe-2"]);
  });

  it("is scoped to the ambient facility", async () => {
    seedNursing();
    db.state.fluidEntries.push(
      fakeFluidEntry(),
      fakeFluidEntry({ id: "fe-2", facilityId: "fac-2", recordedAt: new Date("2016-05-04T08:00:00Z") }),
    );

    const rows = await inFacility(() => listFluidEntries({}));

    expect(rows.map((r) => r.id)).toEqual(["fe-1"]);
  });
});

/* ---------------------------------------------------------- listSpecialEvents */

describe("listSpecialEvents", () => {
  it("maps a patient event with both §1.2 extras", async () => {
    seedNursing();
    db.state.specialEvents.push(fakeSpecialEvent());

    const rows = await inFacility(() => listSpecialEvents({}));

    expect(rows).toEqual([
      {
        id: "se-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        title: "Falls risk assessment",
        details: "High falls risk. Bed rails raised, call bell within reach, attendant requested.",
        at: "2016-05-04T06:20:00.000Z",
        recordedBy: "N. Eze",
      },
    ]);
  });

  it("omits both patient fields on a ward-level event", async () => {
    seedNursing();
    db.state.specialEvents.push(
      fakeSpecialEvent({ patientId: null, wardId: "w-1", title: "Ward fire drill", at: new Date("2016-05-04T10:00:00Z") }),
    );

    const rows = await inFacility(() => listSpecialEvents({}));

    expect(rows[0]).toMatchObject({ title: "Ward fire drill", recordedBy: "N. Eze" });
    expect(rows[0]).not.toHaveProperty("patientEmrId");
    expect(rows[0]).not.toHaveProperty("patientName");
  });

  it("returns events newest-first (specialEventsFor's order)", async () => {
    seedNursing();
    db.state.specialEvents.push(
      fakeSpecialEvent(),
      fakeSpecialEvent({ id: "se-2", at: new Date("2016-05-04T06:40:00Z") }),
      fakeSpecialEvent({ id: "se-3", at: new Date("2016-05-04T10:15:00Z") }),
    );

    const rows = await inFacility(() => listSpecialEvents({}));

    expect(rows.map((r) => r.id)).toEqual(["se-3", "se-2", "se-1"]);
  });

  it("?patient= selects that patient's events and never a ward-level one", async () => {
    seedNursing();
    db.state.specialEvents.push(
      fakeSpecialEvent(),
      fakeSpecialEvent({ id: "se-2", patientId: null, wardId: "w-1", at: new Date("2016-05-04T10:00:00Z") }),
    );

    const rows = await inFacility(() => listSpecialEvents({ patient: "EMR/16/05/0001" }));

    expect(rows.map((r) => r.id)).toEqual(["se-1"]);
  });

  it("is scoped to the ambient facility", async () => {
    seedNursing();
    db.state.specialEvents.push(
      fakeSpecialEvent(),
      fakeSpecialEvent({ id: "se-2", facilityId: "fac-2", at: new Date("2016-05-04T10:00:00Z") }),
    );

    const rows = await inFacility(() => listSpecialEvents({}));

    expect(rows.map((r) => r.id)).toEqual(["se-1"]);
  });
});
