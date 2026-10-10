/**
 * Dashboard + alerts service tests.
 *
 * These drive `src/modules/dashboard/service.ts` directly through the real
 * `runWithContext` → `withReadTransaction` chain. They pin the three wire
 * contracts the module mirrors:
 *
 *   - the 23 summary KPIs (`dashboardCounts()`), including the `beds` object;
 *   - the 8 sidebar keys (`getNavCounts()`);
 *   - the four alert branches (`getAlerts()`), including the "no inbound → no
 *     info alert" rule.
 *
 * The EWS branch is exercised end to end: readings are seeded so the fake's real
 * sort resolves "latest per patient", and the score is computed by the real
 * `modules/nursing/domain/ews.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { runWithContext } from "../../platform/db/request-context.js";
import { env } from "../../config/env.js";
import { addDays, startOfDayInZone } from "../../shared/datetime.js";
import { alerts, dashboardSummary, navCounts } from "./service.js";
import {
  db,
  fakeAdmission,
  fakeAppointment,
  fakeBed,
  fakeBillLine,
  fakeClaim,
  fakeClinicalTask,
  fakeEncounter,
  fakeImagingRequest,
  fakeLabRequest,
  fakePatient,
  fakePrescription,
  fakeProcedureRequest,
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

/** A UTC instant inside the facility's current calendar day. */
function todayAt(hour: number, minute = 0): Date {
  const from = startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE);
  return new Date(from.getTime() + (hour * 60 + minute) * 60_000);
}

beforeEach(() => {
  db.reset();
});

/* ---------------------------------------------------------------- summary */

describe("dashboardSummary", () => {
  it("returns exactly the 23 keys dashboardCounts() defines", async () => {
    const summary = await inFacility(() => dashboardSummary());

    expect(Object.keys(summary).sort()).toEqual(
      [
        "allergyAlerts",
        "appointmentsToday",
        "awaitingCharting",
        "awaitingConfirmation",
        "beds",
        "checkedIn",
        "claimsDraft",
        "claimsOpen",
        "claimsOutstanding",
        "encountersInProgress",
        "imagingAwaiting",
        "inbound",
        "labAwaitingApproval",
        "labOpen",
        "labRejected",
        "prescriptionsFilled",
        "prescriptionsOpen",
        "proceduresStarted",
        "tasksDue",
        "tasksOverdue",
        "unbilledCount",
        "unbilledTotal",
        "walkIns",
      ].sort(),
    );
    expect(Object.keys(summary)).toHaveLength(23);
  });

  it("derives every appointment KPI from the facility's calendar day only", async () => {
    const yesterday = addDays(todayAt(9), -1);
    const tomorrow = addDays(todayAt(9), 1);
    db.reset({
      patients: [fakePatient()],
      appointments: [
        fakeAppointment({ id: "a-1", startsAt: todayAt(8, 0) }),
        fakeAppointment({
          id: "a-2",
          appointmentId: "APT/16/05/0102",
          startsAt: todayAt(9, 0),
          state: "Unconfirmed",
          checkedIn: false,
          walkIn: true,
        }),
        fakeAppointment({ id: "a-3", appointmentId: "APT/16/05/0103", startsAt: todayAt(10, 0), walkIn: true }),
        // Cancelled today — not a booking that stands.
        fakeAppointment({ id: "a-4", appointmentId: "APT/16/05/0104", startsAt: todayAt(11, 0), cancelledAt: new Date() }),
        // Outside the day.
        fakeAppointment({ id: "a-5", appointmentId: "APT/16/05/0105", startsAt: yesterday }),
        fakeAppointment({ id: "a-6", appointmentId: "APT/16/05/0106", startsAt: tomorrow }),
      ],
    });

    const summary = await inFacility(() => dashboardSummary());

    expect(summary.appointmentsToday).toBe(3);
    expect(summary.checkedIn).toBe(2);
    expect(summary.awaitingConfirmation).toBe(1);
    expect(summary.walkIns).toBe(2);
  });

  it("splits encounters into in-progress and awaiting-charting", async () => {
    db.reset({
      patients: [fakePatient()],
      encounters: [
        fakeEncounter({ id: "e-1", state: "In progress" }),
        fakeEncounter({ id: "e-2", encounterId: "ENC/16/05/0042", state: "Checked in", signedOff: false }),
        fakeEncounter({ id: "e-3", encounterId: "ENC/16/05/0043", state: "Checked in", signedOff: true }),
        fakeEncounter({ id: "e-4", encounterId: "ENC/16/05/0044", state: "Completed" }),
      ],
    });

    const summary = await inFacility(() => dashboardSummary());

    expect(summary.encountersInProgress).toBe(1);
    expect(summary.awaitingCharting).toBe(1);
  });

  it("counts only admitted-with-no-bed as inbound", async () => {
    db.reset({
      patients: [fakePatient()],
      beds: [fakeBed()],
      admissions: [
        fakeAdmission({ id: "adm-1" }),
        fakeAdmission({ id: "adm-2", admissionId: "ADM/16/05/0202", bedId: "bed-1" }),
        fakeAdmission({ id: "adm-3", admissionId: "ADM/16/05/0203", admittedAt: null }),
      ],
    });

    const summary = await inFacility(() => dashboardSummary());

    expect(summary.inbound).toBe(1);
  });

  it("serves beds as the bedOccupancy() object over active beds", async () => {
    db.reset({
      beds: [
        fakeBed({ id: "bed-1", status: "Available" }),
        fakeBed({ id: "bed-2", label: "MW-02", status: "Occupied" }),
        fakeBed({ id: "bed-3", label: "MW-03", status: "Cleaning" }),
        fakeBed({ id: "bed-4", label: "MW-04", status: "Reserved" }),
        fakeBed({ id: "bed-5", label: "MW-05", status: "Available", active: false }),
      ],
    });

    const summary = await inFacility(() => dashboardSummary());

    expect(summary.beds).toEqual({
      total: 4,
      occupied: 1,
      available: 1,
      cleaning: 1,
      reserved: 1,
      percentOccupied: 25,
    });
  });

  it("counts lab, imaging, pharmacy and procedure queues by their exact states", async () => {
    db.reset({
      patients: [fakePatient()],
      labRequests: [
        fakeLabRequest({ id: "lr-1", state: "Open Request" }),
        fakeLabRequest({ id: "lr-2", labRequestId: "LAB/16/05/0302", state: "Awaiting approval" }),
        fakeLabRequest({ id: "lr-3", labRequestId: "LAB/16/05/0303", state: "Rejected" }),
        fakeLabRequest({ id: "lr-4", labRequestId: "LAB/16/05/0304", state: "Specimen taken" }),
      ],
      imagingRequests: [
        fakeImagingRequest({ id: "ir-1", state: "Open request" }),
        fakeImagingRequest({ id: "ir-2", imagingRequestId: "SC16/05/04/0004", state: "Awaiting" }),
        fakeImagingRequest({ id: "ir-3", imagingRequestId: "SC16/05/04/0005", state: "Captured" }),
      ],
      prescriptions: [
        fakePrescription({ id: "rx-1", state: "Open" }),
        fakePrescription({ id: "rx-2", prescriptionId: "RX/16/05/0402", state: "Filled", allergyAlert: "Penicillin" }),
        fakePrescription({ id: "rx-3", prescriptionId: "RX/16/05/0403", state: "Open", allergyAlert: "Aspirin" }),
      ],
      procedureRequests: [
        fakeProcedureRequest({ id: "pr-1", status: "Started" }),
        fakeProcedureRequest({ id: "pr-2", procedureId: "RQ16/05/0113", status: "Open" }),
      ],
    });

    const summary = await inFacility(() => dashboardSummary());

    expect(summary.labOpen).toBe(1);
    expect(summary.labAwaitingApproval).toBe(1);
    expect(summary.labRejected).toBe(1);
    expect(summary.imagingAwaiting).toBe(1);
    expect(summary.prescriptionsOpen).toBe(2);
    expect(summary.prescriptionsFilled).toBe(1);
    expect(summary.allergyAlerts).toBe(2);
    expect(summary.proceduresStarted).toBe(1);
  });

  it("totals unbilled charges and outstanding claims in minor units", async () => {
    db.reset({
      patients: [fakePatient()],
      billLines: [
        fakeBillLine({ id: "bl-1", amount: 8500 }),
        fakeBillLine({ id: "bl-2", amount: 1500.5 }),
        fakeBillLine({ id: "bl-3", amount: 999, billed: true }),
        fakeBillLine({ id: "bl-4", amount: 500, voidedAt: new Date() }),
      ],
      claims: [
        fakeClaim({ id: "clm-1", state: "Open", amount: 100_000 }),
        fakeClaim({ id: "clm-2", claimId: "CLM/16/05/0502", state: "Draft", amount: 25_000.5 }),
        fakeClaim({ id: "clm-3", claimId: "CLM/16/05/0503", state: "Paid", amount: 999 }),
        fakeClaim({ id: "clm-4", claimId: "CLM/16/05/0504", state: "Rejected", amount: 4000 }),
      ],
      clinicalTasks: [
        fakeClinicalTask({ id: "ct-1", status: "Due" }),
        fakeClinicalTask({ id: "ct-2", status: "Overdue" }),
        fakeClinicalTask({ id: "ct-3", status: "Completed" }),
      ],
    });

    const summary = await inFacility(() => dashboardSummary());

    expect(summary.unbilledCount).toBe(2);
    expect(summary.unbilledTotal).toBe(10_000.5);
    expect(summary.claimsOpen).toBe(1);
    expect(summary.claimsDraft).toBe(1);
    // Open + Draft + Rejected — every state except "Paid".
    expect(summary.claimsOutstanding).toBe(129_000.5);
    expect(summary.tasksDue).toBe(1);
    expect(summary.tasksOverdue).toBe(1);
  });

  it("is scoped to the ambient facility", async () => {
    db.reset({
      patients: [fakePatient()],
      labRequests: [
        fakeLabRequest({ id: "lr-1", state: "Open Request" }),
        fakeLabRequest({ id: "lr-2", labRequestId: "LAB/99/99/0999", state: "Open Request", facilityId: "fac-2" }),
      ],
    });

    const summary = await inFacility(() => dashboardSummary());

    expect(summary.labOpen).toBe(1);
  });
});

/* ------------------------------------------------------------- nav counts */

describe("navCounts", () => {
  it("returns exactly the 8 sidebar keys with the projected values", async () => {
    const yesterday = addDays(todayAt(9), -1);
    db.reset({
      patients: [fakePatient()],
      beds: [fakeBed()],
      appointments: [
        fakeAppointment({ id: "a-1", startsAt: todayAt(8, 0) }),
        fakeAppointment({ id: "a-2", appointmentId: "APT/16/05/0102", startsAt: yesterday }),
      ],
      encounters: [fakeEncounter({ id: "e-1", state: "In progress" })],
      admissions: [fakeAdmission({ id: "adm-1" })],
      clinicalTasks: [fakeClinicalTask({ id: "ct-1", status: "Overdue" })],
      labRequests: [
        fakeLabRequest({ id: "lr-1", state: "Open Request" }),
        fakeLabRequest({ id: "lr-2", labRequestId: "LAB/16/05/0302", state: "Awaiting approval" }),
        fakeLabRequest({ id: "lr-3", labRequestId: "LAB/16/05/0303", state: "Rejected" }),
      ],
      imagingRequests: [
        fakeImagingRequest({ id: "ir-1", state: "Open request" }),
        fakeImagingRequest({ id: "ir-2", imagingRequestId: "SC16/05/04/0004", state: "Awaiting" }),
      ],
      prescriptions: [fakePrescription({ id: "rx-1", state: "Open" })],
      billLines: [fakeBillLine({ id: "bl-1", amount: 100 })],
      claims: [fakeClaim({ id: "clm-1", state: "Draft" })],
    });

    const counts = await inFacility(() => navCounts());

    expect(Object.keys(counts).sort()).toEqual(
      [
        "/dashboard/appointments",
        "/dashboard/billing",
        "/dashboard/clinical-tasks",
        "/dashboard/encounters",
        "/dashboard/imaging",
        "/dashboard/inpatients",
        "/dashboard/lab",
        "/dashboard/pharmacy",
      ].sort(),
    );
    expect(counts).toEqual({
      "/dashboard/appointments": 1,
      "/dashboard/encounters": 0,
      "/dashboard/inpatients": 1,
      "/dashboard/clinical-tasks": 1,
      "/dashboard/lab": 3,
      "/dashboard/imaging": 2,
      "/dashboard/pharmacy": 1,
      "/dashboard/billing": 2,
    });
  });
});

/* ----------------------------------------------------------------- alerts */

describe("alerts", () => {
  it("returns an empty feed when nothing needs attention", async () => {
    db.reset({
      patients: [fakePatient()],
      vitalReadings: [fakeVitalReading({ id: "vr-1" })],
    });

    const feed = await inFacility(() => alerts());

    // The default reading scores 4 — below the warn threshold.
    expect(feed).toEqual([]);
  });

  it("raises EWS alerts for the latest non-voided reading per patient", async () => {
    const p2 = "00000000-0000-4000-8000-000000000002";
    const p3 = "00000000-0000-4000-8000-000000000003";
    db.reset({
      patients: [
        fakePatient(),
        fakePatient({ id: p2, emrId: "EMR/16/05/0002", firstName: "Ngozi", lastName: "Eze" }),
        fakePatient({ id: p3, emrId: "EMR/16/05/0003", firstName: "Ibrahim", lastName: "Musa" }),
      ],
      vitalReadings: [
        // p-1: one ordinary reading (4) — no alert…
        fakeVitalReading({ id: "vr-1", patientId: "p-1" }),
        // …and a voided critical one that must stay ignored.
        fakeVitalReading({
          id: "vr-1b",
          patientId: "p-1",
          recordedAt: new Date("2026-10-06T10:00:00Z"),
          oxygenSaturation: 85,
          voidedAt: new Date("2026-10-06T11:00:00Z"),
        }),
        // p-2: an older low reading, then a newer warning (score 5).
        fakeVitalReading({ id: "vr-2a", patientId: p2, recordedAt: new Date("2026-10-06T08:00:00Z") }),
        fakeVitalReading({
          id: "vr-2b",
          patientId: p2,
          recordedAt: new Date("2026-10-06T09:00:00Z"),
          oxygenSaturation: 93,
        }),
        // p-3: a danger (score 8).
        fakeVitalReading({
          id: "vr-3",
          patientId: p3,
          recordedAt: new Date("2026-10-06T09:30:00Z"),
          oxygenSaturation: 93,
          avpu: "V",
        }),
      ],
    });

    const feed = await inFacility(() => alerts());

    expect(feed).toEqual([
      {
        id: "ews-EMR/16/05/0002",
        tone: "warn",
        title: "Ngozi Eze — EWS 5",
        detail: "High risk. RR 22, SpO₂ 93%, T 37.4 °C, BP 128/84, pulse 96.",
        href: "/dashboard/patients/EMR%2F16%2F05%2F0002?tab=vitals",
      },
      {
        id: "ews-EMR/16/05/0003",
        tone: "danger",
        title: "Ibrahim Musa — EWS 8",
        detail: "Clinical emergency. RR 22, SpO₂ 93%, T 37.4 °C, BP 128/84, pulse 96.",
        href: "/dashboard/patients/EMR%2F16%2F05%2F0003?tab=vitals",
      },
    ]);
  });

  it("raises a warn alert for each overdue task with its progress detail", async () => {
    db.reset({
      patients: [fakePatient()],
      clinicalTasks: [
        fakeClinicalTask({
          id: "ct-1",
          category: "Temperature",
          interval: "4 hourly",
          completedCount: 1,
          taskCount: 4,
          status: "Overdue",
        }),
        fakeClinicalTask({ id: "ct-2", status: "Due" }),
      ],
    });

    const feed = await inFacility(() => alerts());

    expect(feed).toEqual([
      {
        id: "ct-1",
        tone: "warn",
        title: "Temperature overdue — Amara Okonkwo",
        detail: "4 hourly, 1 of 4 recorded.",
        href: "/dashboard/clinical-tasks",
      },
    ]);
  });

  it("raises a danger alert for each rejected lab request, defaulting the reason", async () => {
    db.reset({
      patients: [fakePatient()],
      labRequests: [
        fakeLabRequest({
          id: "lr-1",
          labRequestId: "LAB/16/05/0301",
          state: "Rejected",
          rejectedReason: "Haemolysed sample",
        }),
        fakeLabRequest({
          id: "lr-2",
          labRequestId: "LAB/16/05/0302",
          state: "Rejected",
          rejectedReason: null,
        }),
        fakeLabRequest({ id: "lr-3", labRequestId: "LAB/16/05/0303", state: "Awaiting approval" }),
      ],
    });

    const feed = await inFacility(() => alerts());

    expect(feed).toEqual([
      {
        id: "LAB/16/05/0301",
        tone: "danger",
        title: "LAB/16/05/0301 rejected — Amara Okonkwo",
        detail: "Haemolysed sample",
        href: "/dashboard/lab",
      },
      {
        id: "LAB/16/05/0302",
        tone: "danger",
        title: "LAB/16/05/0302 rejected — Amara Okonkwo",
        detail: "Specimen rejected by the laboratory.",
        href: "/dashboard/lab",
      },
    ]);
  });

  it("adds one info alert naming the inbound patients, and none when the queue is empty", async () => {
    const p2 = "00000000-0000-4000-8000-000000000002";
    db.reset({
      patients: [
        fakePatient(),
        fakePatient({ id: p2, emrId: "EMR/16/05/0002", firstName: "Ngozi", lastName: "Eze" }),
      ],
      beds: [fakeBed()],
      admissions: [
        fakeAdmission({ id: "adm-1", requestedAt: new Date("2026-10-06T08:00:00Z") }),
        fakeAdmission({ id: "adm-2", admissionId: "ADM/16/05/0202", patientId: p2, requestedAt: new Date("2026-10-06T09:00:00Z") }),
        fakeAdmission({ id: "adm-3", admissionId: "ADM/16/05/0203", bedId: "bed-1" }),
      ],
    });

    const feed = await inFacility(() => alerts());

    expect(feed).toEqual([
      {
        id: "inbound-beds",
        tone: "info",
        title: "2 patients awaiting a bed",
        detail: "Amara Okonkwo, Ngozi Eze",
        href: "/dashboard/inpatients",
      },
    ]);
  });

  it("orders the four branches exactly as lib/alerts.ts builds them", async () => {
    const p2 = "00000000-0000-4000-8000-000000000002";
    db.reset({
      patients: [
        fakePatient(),
        fakePatient({ id: p2, emrId: "EMR/16/05/0002", firstName: "Ngozi", lastName: "Eze" }),
      ],
      beds: [fakeBed()],
      vitalReadings: [
        fakeVitalReading({ id: "vr-1", patientId: p2, oxygenSaturation: 93, recordedAt: new Date("2026-10-06T09:00:00Z") }),
      ],
      clinicalTasks: [
        fakeClinicalTask({ id: "ct-1", category: "Temperature", status: "Overdue" }),
      ],
      labRequests: [fakeLabRequest({ id: "lr-1", state: "Rejected", rejectedReason: null })],
      admissions: [fakeAdmission({ id: "adm-1" })],
    });

    const feed = await inFacility(() => alerts());

    expect(feed.map((alert) => aToneOf(feed, alert.id))).toEqual(["warn", "warn", "danger", "info"]);
  });
});

/** Reads a branch's tone back out of the feed without relying on array order. */
function aToneOf(
  feed: Array<{ id: string; tone: "info" | "warn" | "danger" }>,
  id: string,
): "info" | "warn" | "danger" {
  const match = feed.find((alert) => alert.id === id);
  if (match === undefined) throw new Error(`alert ${id} not in feed`);
  return match.tone;
}