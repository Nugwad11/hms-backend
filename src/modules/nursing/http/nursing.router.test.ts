/**
 * Nursing HTTP contract tests.
 *
 * The five §1.2 read routes run over the real router. The gate checks are one
 * table over all five paths — they assert the *group* decisions (anonymous →
 * 401, wrong permission → 403, wrong method → 405 + `Allow`, malformed
 * `?patient=` → 422), and running them per path is what proves no route
 * registered itself outside `nursing:read` or forgot its `validate`. The
 * per-path tests then check only what the wire adds over the service suite:
 * that the shape the contract promises is the shape that leaves the socket.
 *
 * Borrows the auth scaffolding from the other module suites: `staffFor` grants
 * exactly one permission, `bearerFor` mints a token whose fingerprint matches
 * it.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import { data, problem } from "../../../test-support/http.js";
import {
  db,
  fakeClinicalTask,
  fakeFluidEntry,
  fakeMarEntry,
  fakeMembership,
  fakePatient,
  fakeSession,
  fakeSpecialEvent,
  fakeUser,
  fakeVitalReading,
  type FakeUser,
} from "../../../test-support/fake-db.js";

vi.mock("../../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** The five mounted prefixes — the gate table below runs over all of them. */
const PATHS = [
  "/api/v1/vital-readings",
  "/api/v1/clinical-tasks",
  "/api/v1/mar",
  "/api/v1/fluid-balance",
  "/api/v1/special-events",
] as const;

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

/** A valid logged-in session for a user at `FAC_1`. */
function login(user: FakeUser, sessionId = SESSION_ID) {
  const session = fakeSession({ id: sessionId, userId: "u-1", facilityId: FAC_1 });
  db.reset({
    users: [user],
    memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
    sessions: [session],
  });
  return { user, session };
}

/**
 * Seeds the nursing support cast at `FAC_1`: a `nursing:read` user and the
 * seed patient. Row factories default to `fac-1`, so every push stamps
 * `facilityId: FAC_1` — the tenant the token's `fac` claim carries.
 */
function seedNursing() {
  const { user, session } = login(staffFor("nursing:read"));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe.each(PATHS)("%s", (path) => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(path);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without nursing:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(path).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedNursing();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(path).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedNursing();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${path}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ------------------------------------------------------------ vital readings */

describe("GET /vital-readings", () => {
  it("returns the chart newest-first with EWS derived on read (ADR-013)", async () => {
    const { user, session } = seedNursing();
    db.state.vitalReadings.push(fakeVitalReading({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[0]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    // Clinical lists are per-request state: `ok()` marks them uncacheable.
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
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
        // Computed from the numbers above as the row mapped to the wire.
        ews: { score: 4, level: 1, label: "Medium risk" },
      },
    ]);
  });

  it("keeps another facility's readings off the chart", async () => {
    const { user, session } = seedNursing();
    db.state.vitalReadings.push(
      fakeVitalReading({ facilityId: FAC_1 }),
      fakeVitalReading({
        id: "vr-2",
        facilityId: "fac-2",
        recordedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[0]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["vr-1"]);
  });
});

/* ----------------------------------------------------------- clinical tasks */

describe("GET /clinical-tasks", () => {
  it("returns the board Overdue first, then Due, then Completed", async () => {
    const { user, session } = seedNursing();
    db.state.clinicalTasks.push(
      // Starts are newest-first from the repository; the stable rank sort
      // lifts the groups without disturbing that order inside each one.
      fakeClinicalTask({ facilityId: FAC_1, id: "ct-1", status: "Completed", startsAt: new Date("2016-05-04T08:00:00Z") }),
      fakeClinicalTask({ facilityId: FAC_1, id: "ct-2", status: "Due", startsAt: new Date("2016-05-04T07:00:00Z") }),
      fakeClinicalTask({ facilityId: FAC_1, id: "ct-3", status: "Overdue", startsAt: new Date("2016-05-03T20:00:00Z") }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[1]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const rows = data<Array<{ id: string; startTime: string; status: string }>>(res);
    expect(rows.map((r) => r.id)).toEqual(["ct-3", "ct-2", "ct-1"]);
    // The contract's name for the `startsAt` column.
    expect(rows[0]!.startTime).toBe("2016-05-03T20:00:00.000Z");
  });
});

/* --------------------------------------------------------------------- MAR */

describe("GET /mar", () => {
  it("returns doses in due order, carrying the not-administered reason as comment", async () => {
    const { user, session } = seedNursing();
    db.state.marEntries.push(
      fakeMarEntry({ facilityId: FAC_1, status: "Not administered", notAdministeredReason: "Nil by mouth for theatre list" }),
      fakeMarEntry({ facilityId: FAC_1, id: "mar-2", dueAt: new Date("2016-05-04T21:00:00Z") }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[2]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const rows = data<Array<{ id: string; comment?: string }>>(res);
    expect(rows.map((r) => r.id)).toEqual(["mar-1", "mar-2"]);
    expect(rows[0]).toMatchObject({ comment: "Nil by mouth for theatre list" });
    // Optional in the contract: absent, never null.
    expect(rows[1]).not.toHaveProperty("comment");
  });
});

/* ------------------------------------------------------------ fluid balance */

describe("GET /fluid-balance", () => {
  it("returns the chart chronologically with the §1.2 patient embed", async () => {
    const { user, session } = seedNursing();
    db.state.fluidEntries.push(
      fakeFluidEntry({ facilityId: FAC_1, recordedAt: new Date("2016-05-04T09:00:00Z") }),
      fakeFluidEntry({ facilityId: FAC_1, id: "fe-2", recordedAt: new Date("2016-05-04T07:30:00Z") }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[3]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<unknown[]>(res)).toEqual([
      {
        id: "fe-2",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        direction: "Input",
        route: "IV",
        volumeMl: 500,
        recordedAt: "2016-05-04T07:30:00.000Z",
        recordedBy: "N. Eze",
      },
      {
        id: "fe-1",
        patientEmrId: "EMR/16/05/0001",
        patientName: "Amara Okonkwo",
        direction: "Input",
        route: "IV",
        volumeMl: 500,
        recordedAt: "2016-05-04T09:00:00.000Z",
        recordedBy: "N. Eze",
      },
    ]);
  });
});

/* ----------------------------------------------------------- special events */

describe("GET /special-events", () => {
  it("returns events newest-first, dropping both patient fields on a ward event", async () => {
    const { user, session } = seedNursing();
    db.state.specialEvents.push(
      fakeSpecialEvent({ facilityId: FAC_1 }),
      fakeSpecialEvent({
        facilityId: FAC_1,
        id: "se-2",
        patientId: null,
        wardId: "w-1",
        title: "Ward fire drill",
        at: new Date("2016-05-04T10:00:00Z"),
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATHS[4]).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const rows = data<Array<{ id: string; title: string; patientEmrId?: string }>>(res);
    expect(rows.map((r) => r.id)).toEqual(["se-2", "se-1"]);
    // A ward-level event belongs to no single patient: the §1.2 extras are
    // absent rather than null — the contract types them `string | undefined`.
    expect(rows[0]).not.toHaveProperty("patientEmrId");
    expect(rows[1]).toMatchObject({
      patientEmrId: "EMR/16/05/0001",
      patientName: "Amara Okonkwo",
    });
  });
});
