/**
 * Auth HTTP contract tests.
 *
 * ## Test size and the rate limiter
 *
 * `authRateLimit` is a real, module-level `express-rate-limit` store: it cannot be
 * reset from a test, so this file spends its IP-keyed login/refresh budget like the
 * production client would. Exactly **eight** login/refresh requests are exercised
 * below (the contract, one case each). The locked-account login answers 429, which
 * `chargeable` (per `rate-limit.ts`) treats like a 500+: `skipFailedRequests` does
 * not charge it, so it spends no budget. The burst test runs LAST, after the budget
 * is spent, and proves the 429 wall exists without leaking a hung or extra request
 * into any earlier assertion.
 *
 * Authenticated routes (`/me`, `/logout`, `/sessions`, `/switch-facility`,
 * `/change-password`) are outside the auth tier's IP budget. Their bearer tokens
 * are minted directly — per route, at the exact present time and permissions the
 * seeded row implies — so authenticating them costs the limiter nothing extra.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Response } from "supertest";
import type { Express } from "express";

import { createApp } from "../../../app.js";
import { hashPassword, tokenDigest } from "../../../platform/auth/crypto.js";
import {
  issueAccessToken,
  issueRefreshToken,
  permissionFingerprint,
  verifyAccessToken,
} from "../../../platform/auth/tokens.js";
import { resolvePermissions } from "../../../platform/auth/rbac.js";
import type * as PrismaModule from "../../../platform/db/prisma.js";
import type { Paginated } from "../../../shared/pagination.js";
import { body, data, problem } from "../../../test-support/http.js";
import type { IssuedSession, PasswordChangeResult, SessionProfile, SessionSummary } from "../schemas.js";
import {
  db,
  fakeMembership,
  fakeSession,
  fakeUser,
  type FakeSession,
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

const BASE = "/api/v1/auth";
const PASSWORD = "Meridian!Pass-2026";

/** Valid UUIDs, because `loginSchema.facility` and `switchFacilitySchema` require them. */
const FAC_1 = "11111111-1111-4111-8111-111111111111";
const FAC_2 = "22222222-2222-4222-8222-222222222222";

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

beforeEach(() => {
  db.reset();
});

function encryptedAlice(overrides: Partial<FakeUser> = {}): FakeUser {
  return fakeUser({ id: "u-1", email: "alice@meridian.example", passwordHash, ...overrides });
}

function defaultSeed(user: FakeUser = encryptedAlice(), sessions: FakeSession[] = []): void {
  db.reset({ users: [user], memberships: [fakeMembership("u-1", FAC_1, { isDefault: true })], sessions });
}

/** A bearer token for the seeded user, `pv` matching its database permissions. */
function bearerFor(user: FakeUser, session: FakeSession): Promise<string> {
  const roleKeys = user.roleBindings.flatMap((b) => (b.role ? [b.role.key] : []));
  const granted = user.roleBindings.flatMap((b) =>
    (b.role?.rolePermissions ?? []).map((rp) => rp.permission.key),
  );
  const permissions = resolvePermissions(roleKeys, granted);
  return issueAccessToken({
    sub: user.id,
    fac: session.facilityId,
    sid: session.id,
    rol: roleKeys,
    pv: permissionFingerprint(permissions),
    email: user.email,
    name: `${user.firstName} ${user.lastName}`,
  });
}

/* ----------------------------------------------------------------- cookies */

function setCookies(res: Response): string[] {
  const value = res.get("Set-Cookie");
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

function cookieOf(res: Response, name: string): string | undefined {
  const line = setCookies(res).find((c) => c.startsWith(`${name}=`));
  if (line === undefined) return undefined;
  return line.slice(name.length + 1).split(";")[0];
}

/**
 * The cases below each consume a slice of the shared IP budget; the rate-limit
 * block at the bottom depends on exactly eight of them having charged the store.
 */

/* --------------------------------------------------------------------- login */

describe("POST /auth/login", () => {
  it("succeeds, sets both cookies, and persists the refresh cookie by default", async () => {
    defaultSeed();

    const res = await request(app).post(`${BASE}/login`).send({ email: "alice@meridian.example", password: PASSWORD });

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");

    const issued = data<IssuedSession>(res);
    expect(issued.tokenType).toBe("Bearer");
    const decoded = await verifyAccessToken(issued.accessToken);
    expect(decoded.claims).toMatchObject({ sub: "u-1", fac: FAC_1, sid: issued.profile.session.id });

    expect(cookieOf(res, "meridian_access")).toBe(issued.accessToken);
    // remember defaults to true — the refresh cookie outlives the browser.
    const refreshLine = setCookies(res).find((c) => c.startsWith("meridian_refresh="));
    expect(refreshLine).toMatch(/Max-Age=/);
    expect(cookieOf(res, "meridian_refresh")).toBe(issued.refreshToken);

    const stored = db.state.sessions[0];
    expect(stored?.refreshTokenHash).toBe(tokenDigest(issued.refreshToken));
    expect(stored?.facilityId).toBe(FAC_1);
  });

  it("makes the refresh cookie a browser-session cookie when remember is false", async () => {
    defaultSeed();

    const res = await request(app)
      .post(`${BASE}/login`)
      .send({ email: "alice@meridian.example", password: PASSWORD, remember: false });

    expect(res.status).toBe(200);
    const refreshLine = setCookies(res).find((c) => c.startsWith("meridian_refresh="));
    expect(refreshLine).toBeDefined();
    expect(refreshLine).not.toMatch(/Max-Age=/);
  });

  it("answers an unknown email with the uniform 401 problem", async () => {
    defaultSeed();

    const res = await request(app)
      .post(`${BASE}/login`)
      .send({ email: "ghost@example.com", password: PASSWORD });

    expect(res.status).toBe(401);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(problem(res)).toMatchObject({ status: 401, code: "unauthorized" });
    expect(problem(res).errors).toMatchObject({ reason: "invalid_credentials" });
  });

  it("answers a wrong password with the same 401 and counts the failure", async () => {
    defaultSeed();

    const res = await request(app)
      .post(`${BASE}/login`)
      .send({ email: "alice@meridian.example", password: "wrong-password" });

    expect(res.status).toBe(401);
    expect(problem(res).errors).toEqual(expect.objectContaining({ reason: "invalid_credentials" }));
    expect(db.state.users[0]?.failedLoginCount).toBe(1);
  });

  it("answers a locked account with 429 even when the password is right", async () => {
    defaultSeed(
      encryptedAlice({ failedLoginCount: 5, lockedUntil: new Date(Date.now() + 60_000) }),
    );

    const res = await request(app).post(`${BASE}/login`).send({ email: "alice@meridian.example", password: PASSWORD });

    // The service throws RateLimitError for lockout; with `statusCode === 429`
    // the request does not spend shared login budget either.
    expect(res.status).toBe(429);
    expect(problem(res)).toMatchObject({ code: "rate_limited" });
    expect(problem(res).errors).toMatchObject({ reason: "account_locked" });
    expect(db.state.sessions).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------- refresh */

describe("POST /auth/refresh", () => {
  it("answers a missing refresh cookie with 401 no_refresh_token", async () => {
    defaultSeed();

    const res = await request(app).post(`${BASE}/refresh`).send({});

    expect(res.status).toBe(401);
    expect(problem(res).errors).toMatchObject({ reason: "no_refresh_token" });
  });

  it("rotates the pair and hands back a new session", async () => {
    const presented = issueRefreshToken();
    const s1 = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1, refreshTokenHash: tokenDigest(presented) });
    defaultSeed(encryptedAlice(), [s1]);

    const res = await request(app)
      .post(`${BASE}/refresh`)
      .set("Cookie", `meridian_refresh=${presented}`)
      .send({});

    expect(res.status).toBe(200);
    const issued = data<IssuedSession>(res);
    expect(issued.profile.session.id).not.toBe("s-1");
    const decoded = await verifyAccessToken(issued.accessToken);
    expect(decoded.claims.sid).toBe(issued.profile.session.id);

    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("refresh_rotated");
    const next = db.state.sessions.find((s) => s.id === issued.profile.session.id);
    expect(next?.rotatedFromId).toBe("s-1");
  });

  it("treats a spent token as a replay and revokes the chain", async () => {
    const presented = issueRefreshToken();
    const s1 = fakeSession({
      id: "s-1",
      userId: "u-1",
      facilityId: FAC_1,
      refreshTokenHash: tokenDigest(presented),
      revokedAt: new Date(),
      revokedReason: "refresh_rotated",
    });
    const s2 = fakeSession({ id: "s-2", userId: "u-1", facilityId: FAC_1 });
    defaultSeed(encryptedAlice(), [s1, s2]);

    const res = await request(app)
      .post(`${BASE}/refresh`)
      .set("Cookie", `meridian_refresh=${presented}`)
      .send({});

    expect(res.status).toBe(401);
    expect(problem(res).errors).toMatchObject({ reason: "refresh_replay", sessionId: "s-1" });
    expect(s2.revokedAt).toBeInstanceOf(Date);
    expect(s2.revokedReason).toBe("refresh_replay_detected");
  });

  it("ends an absolutely-expired session with the timeout reason", async () => {
    const presented = issueRefreshToken();
    const s1 = fakeSession({
      id: "s-1",
      userId: "u-1",
      facilityId: FAC_1,
      refreshTokenHash: tokenDigest(presented),
      absoluteExpiresAt: new Date(Date.now() - 1000),
    });
    defaultSeed(encryptedAlice(), [s1]);

    const res = await request(app)
      .post(`${BASE}/refresh`)
      .set("Cookie", `meridian_refresh=${presented}`)
      .send({});

    expect(res.status).toBe(401);
    expect(problem(res).errors).toMatchObject({ reason: "session_absolute_timeout" });
    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("expired");
  });
});

/* --------------------------------------------------------- authenticated set */

describe("authenticated auth routes", () => {
  it("requires credentials for /me", async () => {
    defaultSeed();

    const res = await request(app).get(`${BASE}/me`);

    expect(res.status).toBe(401);
    expect(problem(res).errors).toMatchObject({ reason: "no_credentials" });
  });

  it("keeps unknown auth paths anonymous-hostile (401, never 404)", async () => {
    defaultSeed();

    const res = await request(app).get(`${BASE}/does-not-exist`);

    expect(res.status).toBe(401);
    expect(problem(res).code).toBe("unauthorized");
  });

  it("returns the live profile from a valid bearer", async () => {
    const session = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1 });
    defaultSeed(encryptedAlice(), [session]);

    const res = await request(app).get(`${BASE}/me`).set("Authorization", `Bearer ${await bearerFor(encryptedAlice(), session)}`);

    expect(res.status).toBe(200);
    const profile = data<SessionProfile>(res);
    expect(profile.user.email).toBe("alice@meridian.example");
    expect(profile.session.id).toBe("s-1");
    expect(profile.facility.id).toBe(FAC_1);
    expect(profile.roles).toEqual([]);
    expect(profile.permissions).toEqual([]);
  });

  it("logs out, clearing both cookies and revoking the session", async () => {
    const session = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1 });
    defaultSeed(encryptedAlice(), [session]);

    const res = await request(app)
      .post(`${BASE}/logout`)
      .set("Authorization", `Bearer ${await bearerFor(encryptedAlice(), session)}`);

    expect(res.status).toBe(204);
    const cleared = setCookies(res);
    expect(cleared.some((c) => c.startsWith("meridian_access=;"))).toBe(true);
    expect(cleared.some((c) => c.startsWith("meridian_refresh=;"))).toBe(true);
    expect(session.revokedAt).toBeInstanceOf(Date);
    expect(session.revokedReason).toBe("user_logout");
  });

  it("lists my sessions with the current flag", async () => {
    const session = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1 });
    const other = fakeSession({ id: "s-2", userId: "u-1", facilityId: FAC_1 });
    defaultSeed(encryptedAlice(), [session, other]);

    const res = await request(app).get(`${BASE}/sessions`).set("Authorization", `Bearer ${await bearerFor(encryptedAlice(), session)}`);

    expect(res.status).toBe(200);
    const page = body<Paginated<SessionSummary>>(res);
    expect(page.data.map((s) => s.id)).toEqual(expect.arrayContaining(["s-1", "s-2"]));
    expect(page.data.find((s) => s.id === "s-1")?.current).toBe(true);
    expect(page.data.find((s) => s.id === "s-2")?.current).toBe(false);
    expect(page.meta.hasMore).toBe(false);
    expect(page.meta.nextCursor).toBeNull();
  });

  it("revokes one of my sessions by id", async () => {
    const session = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1 });
    const target = fakeSession({ id: "00000000-0000-4000-8000-000000000002", userId: "u-1", facilityId: FAC_1 });
    defaultSeed(encryptedAlice(), [session, target]);

    const res = await request(app)
      .delete(`${BASE}/sessions/${target.id}`)
      .set("Authorization", `Bearer ${await bearerFor(encryptedAlice(), session)}`);

    expect(res.status).toBe(204);
    expect(target.revokedAt).toBeInstanceOf(Date);
    expect(target.revokedReason).toBe("user_logout");
    expect(session.revokedAt).toBeNull();
  });

  it("answers 404 for a session it cannot find", async () => {
    const session = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1 });
    defaultSeed(encryptedAlice(), [session]);

    const res = await request(app)
      .delete(`${BASE}/sessions/00000000-0000-4000-8000-000000000000`)
      .set("Authorization", `Bearer ${await bearerFor(encryptedAlice(), session)}`);

    expect(res.status).toBe(404);
    expect(problem(res).code).toBe("not_found");
  });

  it("switches facility and re-issues the cookies for the new tenant", async () => {
    const session = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1 });
    db.reset({
      users: [encryptedAlice()],
      memberships: [fakeMembership("u-1", FAC_1, { isDefault: true }), fakeMembership("u-1", FAC_2)],
      sessions: [session],
    });

    const res = await request(app)
      .post(`${BASE}/switch-facility`)
      .set("Authorization", `Bearer ${await bearerFor(encryptedAlice(), session)}`)
      .send({ facilityId: FAC_2 });

    expect(res.status).toBe(200);
    const issued = data<IssuedSession>(res);
    expect(issued.profile.facility.id).toBe(FAC_2);
    expect(body<{ data: IssuedSession; meta: { facilityId: string } }>(res).meta.facilityId).toBe(FAC_2);
    expect(cookieOf(res, "meridian_refresh")).toBe(issued.refreshToken);
    expect(session.revokedAt).toBeInstanceOf(Date);
    expect(session.revokedReason).toBe("facility_switched");
  });

  it("changes the password and reports how many other sessions ended", async () => {
    const session = fakeSession({ id: "s-1", userId: "u-1", facilityId: FAC_1 });
    const other = fakeSession({ id: "s-2", userId: "u-1", facilityId: FAC_1 });
    defaultSeed(encryptedAlice(), [session, other]);

    const res = await request(app)
      .post(`${BASE}/change-password`)
      .set("Authorization", `Bearer ${await bearerFor(encryptedAlice(), session)}`)
      .send({ currentPassword: PASSWORD, newPassword: "Fresh!Pass-2026" });

    expect(res.status).toBe(200);
    const result = data<PasswordChangeResult>(res);
    expect(result.revokedSessions).toBe(1);
    expect(typeof result.changedAt).toBe("string");
    expect(other.revokedAt).toBeInstanceOf(Date);
  });
});

/* ------------------------------------------------------------------ the wall */

describe("the auth rate-limit wall", () => {
  it("answers 429 once the shared login budget is spent", async () => {
    defaultSeed();

    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await request(app)
        .post(`${BASE}/login`)
        .send({ email: "alice@meridian.example", password: `wrong-${randomUUID()}` });
      statuses.push(res.status);
    }

    expect(statuses.some((s) => s === 429)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});