/**
 * Dashboard HTTP contract tests.
 *
 * The three task-8 read endpoints run over the real router: the 401/403 gates,
 * the plain `{ data }` envelope (these are objects, not `Paginated` lists), the
 * exact key sets the frontend computes, and the 405/`Allow` answer for a method
 * no route registers.
 *
 * The service suite (`dashboard.service.test.ts`) owns the value-level logic;
 * this one owns the wire: status, headers, and shape. It seeds through the same
 * factories, so a contract change breaks both files rather than one.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { env } from "../../../config/env.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import { addDays, startOfDayInZone } from "../../../shared/datetime.js";
import { data, problem } from "../../../test-support/http.js";
import {
  db,
  fakeAdmission,
  fakeAppointment,
  fakeBed,
  fakeClinicalTask,
  fakeEncounter,
  fakeLabRequest,
  fakeMembership,
  fakePatient,
  fakeSession,
  fakeVitalReading,
  fakeUser,
  type FakeUser,
} from "../../../test-support/fake-db.js";
import type { AppAlertWire, DashboardSummaryWire } from "../schemas.js";

vi.mock("../../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const SUMMARY = "/api/v1/dashboard/summary";
const NAV_COUNTS = "/api/v1/dashboard/nav-counts";
const ALERTS = "/api/v1/alerts";

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** The 23 keys `dashboardCounts()` defines, sorted. */
const SUMMARY_KEYS = [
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
].sort();

/** The 8 keys `getNavCounts()` defines, sorted. */
const NAV_KEYS = [
  "/dashboard/appointments",
  "/dashboard/billing",
  "/dashboard/clinical-tasks",
  "/dashboard/encounters",
  "/dashboard/imaging",
  "/dashboard/inpatients",
  "/dashboard/lab",
  "/dashboard/pharmacy",
].sort();

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

/** A user whose only grant is `permission`. */
function staffFor(permission: string): FakeUser {
  return fakeUser({
    id: "u-1",
    email: "alice@meridian.example",
    passwordHash,
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "staff",
          rolePermissions: [{ permission: { key: permission } }],
        },
      },
    ],
  });
}

/** A bearer token for `user` at `FAC_1`, `pv` matching its seeded permissions. */
function bearerFor(user: FakeUser, sessionId: string): Promise<string> {
  const roleKeys = user.roleBindings.flatMap((b) => (b.role ? [b.role.key] : []));
  const granted = user.roleBindings.flatMap((b) =>
    (b.role?.rolePermissions ?? []).map((rp) => rp.permission.key),
  );
  const permissions = resolvePermissions(roleKeys, granted);
  return issueAccessToken({
    sub: user.id,
    fac: FAC_1,
    sid: sessionId,
    rol: roleKeys,
    pv: permissionFingerprint(permissions),
    email: user.email,
    name: `${user.firstName} ${user.lastName}`,
  });
}

/** The instant of `hour:00` on the facility's current calendar day. */
function todayAt(hour: number): Date {
  const from = startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE);
  return new Date(from.getTime() + hour * 3_600_000);
}

/**
 * One dashboard reader plus a small, non-empty world: an appointment today, an
 * in-progress encounter, a chart-awaiting encounter, an inbound admission, one
 * live bed, a rejected lab and an overdue task. Enough that every key group is
 * exercised and the alert feed has a non-empty shape to assert against.
 */
function seedDashboard(permission = "dashboard:read"): { user: FakeUser; bearer: Promise<string> } {
  const user = staffFor(permission);
  const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
  db.reset({
    users: [user],
    memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
    sessions: [session],
    patients: [fakePatient({ facilityId: FAC_1 })],
    beds: [fakeBed({ facilityId: FAC_1 })],
    appointments: [
      fakeAppointment({ id: "a-1", facilityId: FAC_1, startsAt: todayAt(9) }),
      // Yesterday — must not count toward "today".
      fakeAppointment({
        id: "a-2",
        appointmentId: "APT/16/05/0102",
        facilityId: FAC_1,
        startsAt: addDays(todayAt(9), -1),
      }),
    ],
    encounters: [
      fakeEncounter({ id: "e-1", facilityId: FAC_1, state: "In progress" }),
      fakeEncounter({
        id: "e-2",
        encounterId: "ENC/16/05/0042",
        facilityId: FAC_1,
        state: "Checked in",
        signedOff: false,
      }),
    ],
    admissions: [fakeAdmission({ id: "adm-1", facilityId: FAC_1 })],
    labRequests: [
      fakeLabRequest({ id: "lr-1", facilityId: FAC_1, state: "Rejected", rejectedReason: null }),
      fakeLabRequest({ id: "lr-2", labRequestId: "LAB/16/05/0302", facilityId: FAC_1, state: "Open Request" }),
    ],
    clinicalTasks: [
      fakeClinicalTask({ id: "ct-1", facilityId: FAC_1, status: "Overdue", category: "Temperature" }),
    ],
    vitalReadings: [fakeVitalReading({ id: "vr-1", facilityId: FAC_1 })],
  });
  return { user, bearer: bearerFor(user, SESSION_ID) };
}

/* --------------------------------------------------------------- summary */

describe("GET /api/v1/dashboard/summary", () => {
  it("answers 401 for an anonymous caller", async () => {
    const response = await request(app).get(SUMMARY);

    expect(response.status).toBe(401);
    expect(String(response.headers["content-type"])).toContain("application/problem+json");
  });

  it("answers 403 without dashboard:read", async () => {
    const { bearer } = seedDashboard("patients:read");

    const response = await request(app)
      .get(SUMMARY)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(response.status).toBe(403);
    expect(problem(response).code).toBe("forbidden");
  });

  it("strips an unknown query parameter instead of rejecting it", async () => {
    const { bearer } = seedDashboard();

    const response = await request(app)
      .get(`${SUMMARY}?ignored=1`)
      .set("Authorization", `Bearer ${await bearer}`);

    // No parameter is part of the contract, so an unexpected one is ignored —
    // the empty query schema is `.strip()`, not `.strict()`.
    expect(response.status).toBe(200);
  });

  it("serves the 23-key KPI object in a plain { data } envelope", async () => {
    const { bearer } = seedDashboard();

    const response = await request(app)
      .get(SUMMARY)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(response.status).toBe(200);
    expect(String(response.headers["cache-control"])).toContain("no-store");
    expect(response.body).toHaveProperty("data");
    // No `meta` on an object payload — that is the `Paginated` envelope's job.
    expect(response.body).not.toHaveProperty("meta");

    const summary = data<DashboardSummaryWire>(response);

    expect(Object.keys(summary).sort()).toEqual(SUMMARY_KEYS);
    expect(Object.keys(summary)).toHaveLength(23);
  });

  it("ships the seeded KPIs, with beds as the occupancy object", async () => {
    const { bearer } = seedDashboard();

    const response = await request(app)
      .get(SUMMARY)
      .set("Authorization", `Bearer ${await bearer}`);
    const summary = data<DashboardSummaryWire>(response);

    expect(summary.appointmentsToday).toBe(1);
    expect(summary.encountersInProgress).toBe(1);
    expect(summary.awaitingCharting).toBe(1);
    expect(summary.inbound).toBe(1);
    expect(summary.labOpen).toBe(1);
    expect(summary.labRejected).toBe(1);
    expect(summary.tasksOverdue).toBe(1);
    expect(summary.beds).toEqual({
      total: 1,
      occupied: 0,
      available: 1,
      cleaning: 0,
      reserved: 0,
      percentOccupied: 0,
    });
  });
});

/* ------------------------------------------------------------ nav-counts */

describe("GET /api/v1/dashboard/nav-counts", () => {
  it("answers 401 for an anonymous caller", async () => {
    const response = await request(app).get(NAV_COUNTS);

    expect(response.status).toBe(401);
  });

  it("answers 403 without dashboard:read", async () => {
    const { bearer } = seedDashboard("patients:read");

    const response = await request(app)
      .get(NAV_COUNTS)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(response.status).toBe(403);
  });

  it("serves exactly the 8 sidebar route depths", async () => {
    const { bearer } = seedDashboard();

    const response = await request(app)
      .get(NAV_COUNTS)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(response.status).toBe(200);
    const counts = data<Record<string, number>>(response);

    expect(Object.keys(counts).sort()).toEqual(NAV_KEYS);
    expect(counts["/dashboard/appointments"]).toBe(1);
    expect(counts["/dashboard/encounters"]).toBe(1);
    expect(counts["/dashboard/inpatients"]).toBe(1);
    expect(counts["/dashboard/clinical-tasks"]).toBe(1);
    expect(counts["/dashboard/lab"]).toBe(2);
  });
});

/* ----------------------------------------------------------------- alerts */

describe("GET /api/v1/alerts", () => {
  it("answers 401 for an anonymous caller", async () => {
    const response = await request(app).get(ALERTS);

    expect(response.status).toBe(401);
  });

  it("answers 403 without dashboard:read", async () => {
    const { bearer } = seedDashboard("patients:read");

    const response = await request(app)
      .get(ALERTS)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(response.status).toBe(403);
  });

  it("serves the feed as a bare array in { data }", async () => {
    const { bearer } = seedDashboard();

    const response = await request(app)
      .get(ALERTS)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(response.status).toBe(200);
    const feed = data<AppAlertWire[]>(response);

    expect(Array.isArray(feed)).toBe(true);
    // The overdue task, the rejected lab and the inbound info alert; the default
    // vitals score 4, below the warn threshold, so no EWS row.
    expect(feed.map((alert) => alert.tone)).toEqual(["warn", "danger", "info"]);
    expect(feed.map((alert) => alert.id)).toEqual(["ct-1", "LAB/16/05/0301", "inbound-beds"]);
    expect(feed[0]).toEqual({
      id: "ct-1",
      tone: "warn",
      title: "Temperature overdue — Amara Okonkwo",
      detail: "4 hourly, 2 of 6 recorded.",
      href: "/dashboard/clinical-tasks",
    });
  });
});

/* ------------------------------------------------------------------ 405s */

describe("wrong methods", () => {
  it("answers 405 with an Allow header for the dashboard routes", async () => {
    const { bearer } = seedDashboard();

    const summary = await request(app)
      .post(SUMMARY)
      .set("Authorization", `Bearer ${await bearer}`);
    const navCounts = await request(app)
      .post(NAV_COUNTS)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(summary.status).toBe(405);
    expect(String(summary.headers.allow)).toContain("GET");
    expect(navCounts.status).toBe(405);
    expect(String(navCounts.headers.allow)).toContain("GET");
  });

  it("answers 405 with an Allow header for /alerts", async () => {
    const { bearer } = seedDashboard();

    const response = await request(app)
      .post(ALERTS)
      .set("Authorization", `Bearer ${await bearer}`);

    expect(response.status).toBe(405);
    expect(String(response.headers.allow)).toContain("GET");
  });
});