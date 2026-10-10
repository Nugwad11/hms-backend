/**
 * Laboratory HTTP contract tests.
 *
 * The §1.2 lab read route runs over the real router. The gate checks assert
 * the *group* decisions (anonymous → 401, wrong permission → 403, wrong
 * method → 405 + `Allow`, malformed `?patient=` → 422), which is what proves
 * no route registered itself outside `lab:read` or forgot its `validate`.
 * The wire tests then check only what the socket adds over the service
 * suite: that the shape the contract promises is the shape that leaves it,
 * and that another facility's worklist stays invisible.
 *
 * Borrows the auth scaffolding from the other module suites: `staffFor`
 * grants exactly one permission, `bearerFor` mints a token whose
 * fingerprint matches it.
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
  fakeLabRequest,
  fakeLabResult,
  fakeMembership,
  fakePatient,
  fakeSession,
  fakeUser,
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

const PATH = "/api/v1/lab-requests";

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
 * Seeds the laboratory support cast at `FAC_1`: a `lab:read` user, the seed
 * patient and the specimen taker. Row factories default to `fac-1`, so every
 * push stamps `facilityId: FAC_1` — the tenant the token's `fac` claim
 * carries.
 */
function seedLab() {
  const { user, session } = login(staffFor("lab:read"));
  db.state.patients.push(fakePatient({ facilityId: FAC_1 }));
  db.state.users.push(
    fakeUser({ id: "u-3", title: "Lab. Tech.", firstName: "A.", lastName: "Ojo" }),
  );
  return { user, session };
}

/* ------------------------------------------------------------ the shared gate */

describe("GET /api/v1/lab-requests", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(PATH);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without lab:read", async () => {
    const { user, session } = login(staffFor("dashboard:read"));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
  });

  it("answers 405 with Allow for a method the route never registers", async () => {
    const { user, session } = seedLab();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).post(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });

  it("answers 422 for a ?patient= value that is neither EMR id nor UUID", async () => {
    const { user, session } = seedLab();
    const bearer = await bearerFor(user, session.id);

    const res = await request(app)
      .get(`${PATH}?patient=not-a-real-patient`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
    expect(problem(res).code).toBe("validation_failed");
  });
});

/* ------------------------------------------------------------------- wire */

describe("GET /api/v1/lab-requests (wire)", () => {
  it("returns the worklist with the business-id id, resolved taker and result lines", async () => {
    const { user, session } = seedLab();
    db.state.labRequests.push(fakeLabRequest({ facilityId: FAC_1 }));
    db.state.labResults.push(fakeLabResult({ facilityId: FAC_1 }));
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    // Clinical lists are per-request state: `ok()` marks them uncacheable.
    expect(String(res.headers["cache-control"])).toContain("no-store");
    expect(data<unknown[]>(res)).toEqual([
      {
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

  it("keeps another facility's requests off the worklist", async () => {
    const { user, session } = seedLab();
    db.state.labRequests.push(
      fakeLabRequest({ facilityId: FAC_1 }),
      fakeLabRequest({
        id: "lr-2",
        labRequestId: "LAB/16/05/0302",
        facilityId: "fac-2",
        requestedAt: new Date("2016-05-04T08:00:00Z"),
      }),
    );
    const bearer = await bearerFor(user, session.id);

    const res = await request(app).get(PATH).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<Array<{ id: string }>>(res).map((r) => r.id)).toEqual(["LAB/16/05/0301"]);
  });
});
