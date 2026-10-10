/**
 * Patients HTTP contract tests.
 *
 * The profile route is exercised over the real `*emrId` wildcard — Express 5,
 * path-to-regexp v8, pinned in `scripts/probe-wildcard-routes.ts` — because
 * `:emrId` could not match a four-segment EMR id and the difference is precisely
 * what a regression would silently reinstate. Trailing-slash and malformed-id
 * requests prove the param rejoin + validation rejects what the URL shape alone
 * would otherwise accept. The `/search` literal route is pinned **before** the
 * wildcard: a wildcard that shadows it would 422 every well-formed search.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword } from "../../../platform/auth/crypto.js";
import { issueAccessToken, permissionFingerprint } from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import type { Paginated } from "../../../shared/pagination.js";
import { body, data, problem } from "../../../test-support/http.js";
import {
  db,
  fakeAllergen,
  fakeMembership,
  fakePatient,
  fakeSession,
  fakeUser,
  type FakeAllergenRow,
  type FakePatientRow,
  type FakeUser,
} from "../../../test-support/fake-db.js";
import type { PatientSearchHitWire, PatientWire } from "../schemas.js";

vi.mock("../../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const app: Express = createApp();

const BASE = "/api/v1/patients";
const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs: `fakeSession` and the token claims require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const FAC_2 = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

/** A user whose only grant is `patients:read` — the registration desk. */
function receptionist(overrides: Partial<FakeUser> = {}): FakeUser {
  return fakeUser({
    id: "u-1",
    email: "alice@meridian.example",
    passwordHash,
    roleBindings: [
      {
        role: {
          id: "role-1",
          key: "receptionist",
          rolePermissions: [{ permission: { key: "patients:read" } }],
        },
      },
    ],
    ...overrides,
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

/**
 * Seeds the live session and patient store, then returns what a test needs to
 * mint its own token so a test that changes the user's permissions can still
 * sign a `pv` that matches.
 */
function seedReady(patients: FakePatientRow[] = [], allergens: FakeAllergenRow[] = []) {
  const user = receptionist();
  const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
  db.reset({
    users: [user],
    memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
    sessions: [session],
    patients,
    allergens,
  });
  return { user, session };
}

function authFor(user: FakeUser, sessionId: string): Promise<string> {
  return bearerFor(user, sessionId).then((token) => token);
}

/* --------------------------------------------------------------- the list */

describe("GET /patients", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(BASE);
    expect(res.status).toBe(401);
  });

  it("paginates live patients newest-registered first", async () => {
    const { user, session } = seedReady([
      fakePatient({ id: "p-1", facilityId: FAC_1, emrId: "EMR/16/05/0001", registeredAt: new Date("2015-11-02T10:14:00Z") }),
      fakePatient({ id: "p-2", facilityId: FAC_1, emrId: "EMR/16/05/0002", registeredAt: new Date("2016-02-19T08:55:00Z") }),
      fakePatient({ id: "p-3", facilityId: FAC_1, emrId: "EMR/16/05/0003", registeredAt: new Date("2016-04-28T12:02:00Z") }),
      fakePatient({ id: "p-4", facilityId: FAC_1, emrId: "EMR/16/05/0004", registeredAt: new Date("2016-05-01T00:00:00Z"), deletedAt: new Date() }),
    ]);
    const bearer = await authFor(user, session.id);

    const res = await request(app).get(`${BASE}?limit=2`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(String(res.headers["cache-control"])).toContain("no-store");
    const page = body<Paginated<PatientWire>>(res);
    expect(page.data.map((p) => p.emrId)).toEqual(["EMR/16/05/0003", "EMR/16/05/0002"]);
    expect(page.meta.limit).toBe(2);
    // Three live patients against a page of two: the cursor must continue.
    expect(page.meta.hasMore).toBe(true);
    expect(page.meta.nextCursor).toBeTypeOf("string");
  });

  it("continues onto the next page with the cursor", async () => {
    const { user, session } = seedReady([
      fakePatient({ id: "p-1", facilityId: FAC_1, emrId: "EMR/16/05/0001", registeredAt: new Date("2015-11-02T10:14:00Z") }),
      fakePatient({ id: "p-2", facilityId: FAC_1, emrId: "EMR/16/05/0002", registeredAt: new Date("2016-02-19T08:55:00Z") }),
      fakePatient({ id: "p-3", facilityId: FAC_1, emrId: "EMR/16/05/0003", registeredAt: new Date("2016-04-28T12:02:00Z") }),
    ]);
    const bearer = await authFor(user, session.id);

    const first = await request(app).get(`${BASE}?limit=2`).set("Authorization", `Bearer ${bearer}`);
    const firstPage = body<Paginated<PatientWire>>(first);
    expect(firstPage.meta.hasMore).toBe(true);
    const next = firstPage.meta.nextCursor ?? "";

    const second = await request(app)
      .get(`${BASE}?limit=2&cursor=${encodeURIComponent(next)}`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(second.status).toBe(200);
    const secondPage = body<Paginated<PatientWire>>(second);
    expect(secondPage.data.map((p) => p.emrId)).toEqual(["EMR/16/05/0001"]);
    expect(secondPage.meta.hasMore).toBe(false);
  });

  it("answers 403 for a user without patients:read", async () => {
    const user = receptionist({ roleBindings: [] });
    const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
    db.reset({
      users: [user],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
      sessions: [session],
    });
    const bearer = await authFor(user, session.id);

    const res = await request(app).get(`${BASE}?limit=1`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
    expect(problem(res).code).toBe("forbidden");
  });
});

/* ---------------------------------------------------------- the profile */

describe("GET /patients/:emrId", () => {
  it("serves the wire profile over the four-segment wildcard", async () => {
    const { user, session } = seedReady(
      [fakePatient({ id: "p-1", facilityId: FAC_1 })],
      [
        fakeAllergen("p-1", { allergen: "Penicillin", enteredAt: new Date("2016-01-18T09:30:00Z") }),
        fakeAllergen("p-1", { allergen: "Aspirin", retiredAt: new Date("2017-01-01T00:00:00Z") }),
      ],
    );
    const bearer = await authFor(user, session.id);

    const res = await request(app).get(`${BASE}/EMR/16/05/0001`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const patient = data<PatientWire>(res);
    expect(patient.emrId).toBe("EMR/16/05/0001");
    expect(patient.dateOfBirth).toBe("1984-03-12");
    expect(patient.outstandingBalance).toBe(148250);
    expect(patient.insurer).toBe("Zenith Health Assurance");
    expect(patient.lastVisit).toBe("2026-10-04T11:20:00.000Z");
    expect(patient.allergens).toHaveLength(1);
    expect(patient.allergens[0]?.allergen).toBe("Penicillin");
  });

  it("answers 422 for a single-segment id that is not an EMR id", async () => {
    const { user, session } = seedReady();
    const bearer = await authFor(user, session.id);

    const res = await request(app).get(`${BASE}/not-an-emr`).set("Authorization", `Bearer ${bearer}`);

    // Validation failures are 422 `validation_failed` everywhere in this API.
    expect(res.status).toBe(422);
  });

  it("answers 422 for a trailing slash after a well-formed EMR id", async () => {
    const { user, session } = seedReady();
    const bearer = await authFor(user, session.id);

    const res = await request(app).get(`${BASE}/EMR/16/05/0001/`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(422);
  });

  it("answers 404 for an unknown EMR id", async () => {
    const { user, session } = seedReady([fakePatient({ id: "p-1", facilityId: FAC_1 })]);
    const bearer = await authFor(user, session.id);

    const res = await request(app).get(`${BASE}/EMR/99/99/9999`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(404);
    const doc = problem(res);
    expect(doc.code).toBe("not_found");
  });

  it("never reveals a patient of another facility, even by EMR id", async () => {
    const { user, session } = seedReady([
      fakePatient({ id: "p-9", facilityId: FAC_2, emrId: "EMR/16/05/0001" }),
    ]);
    const bearer = await authFor(user, session.id);

    const res = await request(app).get(`${BASE}/EMR/16/05/0001`).set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(404);
  });

  it("answers 405 with Allow for a method the resource does not expose", async () => {
    const { user, session } = seedReady([fakePatient({ id: "p-1", facilityId: FAC_1 })]);
    const bearer = await authFor(user, session.id);

    const res = await request(app)
      .post(`${BASE}/EMR/16/05/0001`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(405);
    expect(res.get("Allow")).toContain("GET");
  });
});

/* --------------------------------------------------------------- the search */

describe("GET /patients/search", () => {
  it("answers 401 for an anonymous request", async () => {
    const res = await request(app).get(`${BASE}/search?q=EMR/16/05/0001`);
    expect(res.status).toBe(401);
  });

  it("answers 403 for a user without patients:read", async () => {
    const user = receptionist({ roleBindings: [] });
    const session = fakeSession({ id: SESSION_ID, userId: "u-1", facilityId: FAC_1 });
    db.reset({
      users: [user],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })],
      sessions: [session],
    });
    const bearer = await authFor(user, session.id);

    const res = await request(app)
      .get(`${BASE}/search?q=EMR/16/05/0001`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(403);
    expect(problem(res).code).toBe("forbidden");
  });

  it("answers 422 when q is missing or blank", async () => {
    const { user, session } = seedReady();
    const bearer = await authFor(user, session.id);

    for (const suffix of ["", "?q=", "?q=%20%20"]) {
      const res = await request(app)
        .get(`${BASE}/search${suffix}`)
        .set("Authorization", `Bearer ${bearer}`);
      expect(res.status).toBe(422);
      expect(problem(res).code).toBe("validation_failed");
    }
  });

  it("serves ranked hits over the literal /search route, not the *emrId wildcard", async () => {
    // Regression pin: `*emrId` matches `/search` as a single segment and the
    // params schema would reject "search" with a 422. The literal route must be
    // registered first.
    const { user, session } = seedReady([
      fakePatient({ id: "p-1", facilityId: FAC_1 }),
      fakePatient({ id: "p-2", facilityId: FAC_1, emrId: "EMR/16/05/0002" }),
    ]);
    const bearer = await authFor(user, session.id);

    const res = await request(app)
      .get(`${BASE}/search?q=EMR/16/05/0001`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    const hits = data<PatientSearchHitWire[]>(res);
    expect(hits.map((h) => h.emrId)).toEqual(["EMR/16/05/0001"]);
    expect(hits[0]).toMatchObject({
      name: "Amara Okonkwo",
      sex: "Female",
      phone: "+234 803 441 2287",
      billingProfile: "Insurance",
      outstandingBalance: 148250,
    });
    expect(hits[0]?.age).toBeTypeOf("number");
  });

  it("never reveals another facility's patients through search", async () => {
    const { user, session } = seedReady([
      fakePatient({ id: "p-9", facilityId: FAC_2 }),
    ]);
    const bearer = await authFor(user, session.id);

    const res = await request(app)
      .get(`${BASE}/search?q=EMR/16/05/0001`)
      .set("Authorization", `Bearer ${bearer}`);

    expect(res.status).toBe(200);
    expect(data<PatientSearchHitWire[]>(res)).toEqual([]);
  });
});