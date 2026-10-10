/**
 * Auth service tests — decisions, run against the in-memory fake DB.
 *
 * These tests drive `src/modules/auth/service.ts` directly, with no HTTP layer and
 * therefore no rate limiter: lockouts, replay chains and the audit trail are all
 * exercised here where the budget is unlimited. The HTTP contract (cookies, 401
 * uniformity, the real 429 burst) lives in `http/auth.router.test.ts`.
 *
 * ## What is real here
 *
 *   - **Argon2.** Passwords are hashed and verified with the production parameters.
 *     A test that swapped in `fakeVerify` for everything would not catch a login
 *     that stopped verifying at all.
 *   - **JWT.** Access tokens are minted and verified with the real issuer.
 *   - **The tenant context.** Applications that run in a facility scope go through
 *     the real `runWithContext` → `withTenantTransaction` chain, so the audit rows
 *     they write land on the right facility's chain.
 */
import argon2 from "argon2";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type * as PrismaModule from "../../platform/db/prisma.js";
import { hashPassword, tokenDigest, verifyPassword } from "../../platform/auth/crypto.js";
import { issueRefreshToken, verifyAccessToken } from "../../platform/auth/tokens.js";
import { runWithContext, type Actor } from "../../platform/db/request-context.js";
import {
  changePassword,
  listMySessions,
  login,
  logout,
  me,
  refresh,
  revokeSessionById,
  switchFacility,
  type AuthRequestContext,
} from "./service.js";
import {
  db,
  fakeMembership,
  fakeSession,
  fakeUser,
  type FakeAuditRow,
  type FakeMembership,
  type FakeUser,
} from "../../test-support/fake-db.js";

vi.mock("../../platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  // Resolved inside the factory so the mock does not reference a top-level
  // import before the module registry has initialised it (vitest TDZ).
  const fake = await import("../../test-support/fake-db.js");
  return { ...actual, prisma: fake.db.client };
});

/* ------------------------------------------------------------------- setup */

const PASSWORD = "Meridian!Pass-2026";
const OLD_PASSWORD = "Old!Password-2026";
const NEW_PASSWORD = "Fresh!Pass-2026";
const WEAK_PASSWORD = "weak";

const ctx: AuthRequestContext = { requestId: "req-test-1", ipAddress: "127.0.0.1", userAgent: "vitest" };

let aliceHash: string;
let oldHash: string;
let weakHash: string;

beforeAll(async () => {
  aliceHash = await hashPassword(PASSWORD);
  oldHash = await hashPassword(OLD_PASSWORD);
  // Deliberately weaker parameters than the current configuration, so
  // `needsRehash` reads them as stale.
  weakHash = await argon2.hash(PASSWORD, {
    type: argon2.argon2id,
    memoryCost: 8192,
    timeCost: 1,
    parallelism: 1,
  });
});

function alice(overrides: Partial<FakeUser> = {}): FakeUser {
  return fakeUser({ id: "u-1", email: "alice@meridian.example", passwordHash: aliceHash, ...overrides });
}

function membership(facilityId: string, overrides: Partial<FakeMembership> = {}): FakeMembership {
  return fakeMembership("u-1", facilityId, overrides);
}

function actorFor(overrides: Partial<Actor> = {}): Actor {
  return {
    userId: "u-1",
    email: "alice@meridian.example",
    displayName: "Alice Adeyemi",
    facilityId: "fac-1",
    permissions: new Set<string>(),
    sessionId: "s-1",
    ...overrides,
  };
}

function lastAudit(): FakeAuditRow | undefined {
  return db.state.audit.at(-1);
}

beforeEach(() => {
  db.reset();
});

/* -------------------------------------------------------------------- login */

describe("login", () => {
  it("mints a verifiable session pair and writes the audit row", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
    });

    const { session, facilityId } = await login({ email: "Alice@Meridian.example", password: PASSWORD, remember: true }, ctx);

    expect(facilityId).toBe("fac-1");
    expect(session.tokenType).toBe("Bearer");
    expect(session.mustChangePassword).toBe(false);
    expect(session.mfaRequired).toBe(false);
    expect(session.profile.facility.id).toBe("fac-1");

    const decoded = await verifyAccessToken(session.accessToken);
    expect(decoded.claims).toMatchObject({ sub: "u-1", fac: "fac-1", rol: [] });
    // The `sid` claim is the row's id, generated exactly once — a mismatch would
    // make every `authenticate` call reject the token.
    expect(decoded.claims.sid).toBe(session.profile.session.id);

    const stored = db.state.sessions.find((s) => s.id === session.profile.session.id);
    expect(stored).toBeDefined();
    expect(stored?.refreshTokenHash).toBe(tokenDigest(session.refreshToken));
    expect(stored?.rotatedFromId).toBeNull();

    const audit = lastAudit();
    expect(audit?.action).toBe("auth.login");
    expect(audit?.actorId).toBe("u-1");
    expect(audit?.businessId).toBe("alice@meridian.example");
    expect(audit?.after).toEqual({ facilityId: "fac-1" });
  });

  it("honours an explicit facility choice", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true }), membership("fac-2")],
    });

    const { session } = await login({ email: alice().email, password: PASSWORD, remember: true, facility: "fac-2" }, ctx);
    expect(session.profile.facility.id).toBe("fac-2");
    expect(db.state.sessions[0]?.facilityId).toBe("fac-2");
  });

  it("rejects an unknown email with the generic 401 and writes nothing", async () => {
    db.reset({ users: [alice()], memberships: [membership("fac-1", { isDefault: true })] });
    const before = { users: [...db.state.users], audit: db.state.audit.length };

    await expect(login({ email: "ghost@example.com", password: PASSWORD, remember: true }, ctx)).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
      details: { reason: "invalid_credentials" },
    });
    expect(db.state.users).toEqual(before.users);
    expect(db.state.audit.length).toBe(before.audit);
  });

  it("counts a wrong password and keeps counting", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
    });

    await expect(login({ email: alice().email, password: "wrong-password", remember: true }, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(db.state.users[0]?.failedLoginCount).toBe(1);

    await expect(login({ email: alice().email, password: "wrong-password", remember: true }, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(db.state.users[0]?.failedLoginCount).toBe(2);
  });

  it("locks the account at the threshold and refuses even the right password", async () => {
    db.reset({
      users: [alice({ failedLoginCount: 4, lockedUntil: null })],
      memberships: [membership("fac-1", { isDefault: true })],
    });

    // The fifth failure crosses the threshold and applies the lock.
    await expect(login({ email: alice().email, password: "wrong-password", remember: true }, ctx)).rejects.toMatchObject({
      status: 401,
    });
    const afterFailure = db.state.users[0];
    expect(afterFailure?.failedLoginCount).toBe(5);
    expect(afterFailure?.lockedUntil).toBeInstanceOf(Date);

    // While locked, the correct password still fails — with the specific answer,
    // since the password was right.
    await expect(login({ email: alice().email, password: PASSWORD, remember: true }, ctx)).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      details: { reason: "account_locked" },
    });
    expect(db.state.users[0]?.failedLoginCount).toBe(5);
    expect(db.state.sessions).toHaveLength(0);

    // And further wrong attempts stop driving the counter up.
    await expect(login({ email: alice().email, password: "wrong-password", remember: true }, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(db.state.users[0]?.failedLoginCount).toBe(5);
  });

  it("restarts the counter once an expired lock has been served", async () => {
    db.reset({
      users: [alice({ failedLoginCount: 5, lockedUntil: new Date(Date.now() - 60_000) })],
      memberships: [membership("fac-1", { isDefault: true })],
    });

    await expect(login({ email: alice().email, password: "wrong-password", remember: true }, ctx)).rejects.toMatchObject({
      status: 401,
    });
    expect(db.state.users[0]?.failedLoginCount).toBe(1);
    expect(db.state.users[0]?.lockedUntil).toBeNull();
  });

  it("rejects deleted and non-active accounts with the same 401 and counts the failure", async () => {
    db.reset({
      users: [alice({ deletedAt: new Date(), status: "Active" })],
      memberships: [membership("fac-1", { isDefault: true })],
    });
    await expect(login({ email: alice().email, password: PASSWORD, remember: true }, ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "invalid_credentials" },
    });
    expect(db.state.users[0]?.failedLoginCount).toBe(1);
  });

  it("refuses an MFA-enabled account while MFA is unimplemented", async () => {
    db.reset({
      users: [alice({ mfaEnabled: true })],
      memberships: [membership("fac-1", { isDefault: true })],
    });
    await expect(login({ email: alice().email, password: PASSWORD, remember: true }, ctx)).rejects.toMatchObject({
      status: 422,
      code: "unprocessable",
      details: { reason: "mfa_required" },
    });
  });

  it("answers a facility the user does not belong to with the generic 401", async () => {
    db.reset({ users: [alice()], memberships: [membership("fac-1", { isDefault: true })] });
    await expect(
      login({ email: alice().email, password: PASSWORD, remember: true, facility: "fac-2" }, ctx),
    ).rejects.toMatchObject({
      status: 401,
      details: { reason: "invalid_credentials" },
    });
  });

  it("clears the failed counter in the same transaction as a successful login", async () => {
    db.reset({
      users: [alice({ failedLoginCount: 3 })],
      memberships: [membership("fac-1", { isDefault: true })],
    });
    await login({ email: alice().email, password: PASSWORD, remember: true }, ctx);
    expect(db.state.users[0]?.failedLoginCount).toBe(0);
    expect(db.state.users[0]?.lockedUntil).toBeNull();
  });

  it("upgrades a stale hash without treating the login as a password change", async () => {
    db.reset({
      users: [fakeUser({ passwordHash: weakHash, mustChangePassword: true })],
      memberships: [membership("fac-1", { isDefault: true })],
    });

    await login({ email: alice().email, password: PASSWORD, remember: true }, ctx);

    const after = db.state.users[0];
    expect(after?.passwordHash).not.toBe(weakHash);
    expect(await verifyPassword(after?.passwordHash ?? "", PASSWORD)).toBe(true);
    // The semantics that `replacePassword` would have clobbered must survive:
    expect(after?.passwordChangedAt).toBeNull();
    expect(after?.mustChangePassword).toBe(true);
    expect(after?.passwordHistory).toEqual([]);
  });

  it("reports mustChangePassword from an administrator instruction or an expiry", async () => {
    db.reset({
      users: [alice({ mustChangePassword: true })],
      memberships: [membership("fac-1", { isDefault: true })],
    });
    const forced = await login({ email: alice().email, password: PASSWORD, remember: true }, ctx);
    expect(forced.session.mustChangePassword).toBe(true);

    db.reset({
      users: [alice({ mustChangePassword: false, passwordExpiresAt: new Date(Date.now() - 1000) })],
      memberships: [membership("fac-1", { isDefault: true })],
    });
    const expired = await login({ email: alice().email, password: PASSWORD, remember: true }, ctx);
    expect(expired.session.mustChangePassword).toBe(true);
  });
});

/* ------------------------------------------------------------------ refresh */

describe("refresh", () => {
  function presentToken(): string {
    return issueRefreshToken();
  }

  it("rotates the pair, inheriting the absolute ceiling", async () => {
    const presented = presentToken();
    const fixedCeiling = new Date(Date.now() + 1_000_000);
    const s1 = fakeSession({
      id: "s-1",
      refreshTokenHash: tokenDigest(presented),
      absoluteExpiresAt: fixedCeiling,
    });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1],
    });

    const { session } = await refresh(presented, ctx);

    // Old row revoked and superseded; new row in the chain with the same ceiling.
    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("refresh_rotated");
    const s2 = db.state.sessions.find((s) => s.id === session.profile.session.id);
    expect(s2).toBeDefined();
    expect(s2?.rotatedFromId).toBe("s-1");
    expect(s2?.absoluteExpiresAt).toBe(fixedCeiling);

    const decoded = await verifyAccessToken(session.accessToken);
    expect(decoded.claims.sid).toBe(s2?.id);

    // Rotation is not an event worth auditing — the login was.
    expect(db.state.audit).toHaveLength(0);
  });

  it("rejects an unknown refresh token", async () => {
    db.reset({ users: [alice()], memberships: [membership("fac-1", { isDefault: true })] });
    await expect(refresh(presentToken(), ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "refresh_invalid" },
    });
  });

  it("reports an ordinary revoked token without touching anything else", async () => {
    const presented = presentToken();
    const s1 = fakeSession({
      id: "s-1",
      refreshTokenHash: tokenDigest(presented),
      revokedAt: new Date(),
      revokedReason: "user_logout",
    });
    const s2 = fakeSession({ id: "s-2", userId: "u-1" });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1, s2],
    });

    await expect(refresh(presented, ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "session_revoked" },
    });
    // No chain revoke, no extra writes.
    expect(s2.revokedAt).toBeNull();
    expect(db.state.audit).toHaveLength(0);
  });

  it("treats a second use of a rotated token as a replay and revokes the chain", async () => {
    const presented = presentToken();
    const s1 = fakeSession({
      id: "s-1",
      refreshTokenHash: tokenDigest(presented),
      revokedAt: new Date(),
      revokedReason: "refresh_rotated",
      rotatedFromId: "s-0",
    });
    const s2 = fakeSession({ id: "s-2", userId: "u-1" });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1, s2],
    });

    await expect(refresh(presented, ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "refresh_replay", sessionId: "s-1" },
    });
    // The live sibling session at the same facility dies with the chain.
    expect(s2.revokedAt).toBeInstanceOf(Date);
    expect(s2.revokedReason).toBe("refresh_replay_detected");
    const audit = lastAudit();
    expect(audit?.action).toBe("auth.session_revoked");
    expect(audit?.actorId).toBe("u-1");
    expect(audit?.after).toMatchObject({ reason: "refresh_replay_detected" });
  });

  it("ends and reports an absolute-timeout session", async () => {
    const presented = presentToken();
    const s1 = fakeSession({
      id: "s-1",
      refreshTokenHash: tokenDigest(presented),
      absoluteExpiresAt: new Date(Date.now() - 1000),
    });
    db.reset({ users: [alice()], memberships: [membership("fac-1", { isDefault: true })], sessions: [s1] });

    await expect(refresh(presented, ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "session_absolute_timeout" },
    });
    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("expired");
  });

  it("ends and reports a session whose account was deleted", async () => {
    const presented = presentToken();
    const s1 = fakeSession({ id: "s-1", refreshTokenHash: tokenDigest(presented) });
    db.reset({
      users: [alice({ deletedAt: new Date() })],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1],
    });

    await expect(refresh(presented, ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "account_deleted" },
    });
    expect(s1.revokedAt).toBeInstanceOf(Date);
  });

  it("ends and reports a session whose membership went inactive", async () => {
    const presented = presentToken();
    const s1 = fakeSession({ id: "s-1", refreshTokenHash: tokenDigest(presented) });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { active: false })],
      sessions: [s1],
    });

    await expect(refresh(presented, ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "membership_inactive" },
    });
    expect(s1.revokedAt).toBeInstanceOf(Date);
  });

  it("ends and reports a session whose password changed after it was created", async () => {
    const presented = presentToken();
    const createdAt = new Date(Date.now() - 3_600_000);
    const s1 = fakeSession({ id: "s-1", refreshTokenHash: tokenDigest(presented), createdAt });
    db.reset({
      users: [alice({ passwordChangedAt: new Date(createdAt.getTime() + 1000) })],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1],
    });

    await expect(refresh(presented, ctx)).rejects.toMatchObject({
      status: 401,
      details: { reason: "credentials_changed" },
    });
    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("password_changed");
  });
});

/* ------------------------------------------------------------------- logout */

describe("logout", () => {
  it("ends this session and audits it with the actor's identity", async () => {
    const s1 = fakeSession({ id: "s-1", userId: "u-1" });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1],
    });
    const actor = actorFor({ sessionId: "s-1" });

    const result = await runWithContext(
      { requestId: "r-1", startedAt: 0, facilityId: "fac-1", actor },
      () => logout(actor, ctx),
    );

    expect(result.endedSessions).toBe(1);
    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("user_logout");
    expect(lastAudit()?.action).toBe("auth.logout");
    expect(lastAudit()?.actorId).toBe("u-1");
    expect(lastAudit()?.after).toEqual({ wasLive: true });
  });

  it("is idempotent but still records the attempt", async () => {
    const s1 = fakeSession({ id: "s-1", userId: "u-1", revokedAt: new Date(), revokedReason: "user_logout" });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1],
    });
    const actor = actorFor({ sessionId: "s-1" });

    const result = await runWithContext(
      { requestId: "r-1", startedAt: 0, facilityId: "fac-1", actor },
      () => logout(actor, ctx),
    );
    expect(result.endedSessions).toBe(0);
    expect(lastAudit()?.after).toEqual({ wasLive: false });
  });
});

/* ---------------------------------------------------------- revoke sessions */

describe("revokeSessionById", () => {
  it("revokes one live session and audits it", async () => {
    const s1 = fakeSession({ id: "s-1", userId: "u-1" });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1],
    });
    const actor = actorFor({ sessionId: "s-1" });

    await runWithContext({ requestId: "r-1", startedAt: 0, facilityId: "fac-1", actor }, () =>
      revokeSessionById(actor, s1.id, ctx),
    );

    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("user_logout");
    expect(lastAudit()?.action).toBe("auth.session_revoked");
    expect(lastAudit()?.entityId).toBe(s1.id);
  });

  it("answers 404 for a session that is not live and theirs", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [],
    });
    const actor = actorFor({ sessionId: "s-1" });

    await expect(
      runWithContext({ requestId: "r-1", startedAt: 0, facilityId: "fac-1", actor }, () =>
        revokeSessionById(actor, "no-such-session", ctx),
      ),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(db.state.audit).toHaveLength(0);
  });
});

/* ---------------------------------------------------------------------- me */

describe("me", () => {
  it("returns the live profile, roles from the row, permissions from the actor", async () => {
    const user = fakeUser({
      roleBindings: [
        {
          role: {
            id: "role-1",
            key: "doctor",
            rolePermissions: [{ permission: { key: "patients:read" } }],
          },
        },
      ],
    });
    const s1 = fakeSession({ id: "s-1", userId: "u-1" });
    db.reset({
      users: [user],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1],
    });
    const actor = actorFor({ sessionId: "s-1", permissions: new Set(["patients:read", "encounters:read"]) });

    const profile = await me(actor);

    expect(profile.user.email).toBe("alice@meridian.example");
    expect(profile.roles).toEqual(["doctor"]);
    expect(profile.permissions).toEqual(["encounters:read", "patients:read"]);
    expect(profile.memberships).toEqual([
      { facilityId: "fac-1", facilityName: "Meridian General", facilitySlug: "meridian-general", isDefault: true },
    ]);
    expect(profile.session.id).toBe("s-1");
  });

  it("answers 401 when the session row is gone", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [],
    });
    await expect(me(actorFor({ sessionId: "gone" }))).rejects.toMatchObject({
      status: 401,
      details: { reason: "session_not_found" },
    });
  });

  it("answers 403 when the actor facility is not a membership", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-3", { isDefault: true })],
      sessions: [fakeSession({ id: "s-1", userId: "u-1", facilityId: "fac-1" })],
    });
    await expect(me(actorFor({ sessionId: "s-1" }))).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });
  });
});

/* --------------------------------------------------------- change password */

describe("changePassword", () => {
  it("replaces the hash, keeps history newest-first, revokes other sessions and audits", async () => {
    const s1 = fakeSession({ id: "s-1", userId: "u-1" });
    const s2 = fakeSession({ id: "s-2", userId: "u-1" });
    db.reset({
      users: [alice({ passwordHistory: [oldHash] })],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1, s2],
    });
    const actor = actorFor({ sessionId: "s-1" });

    const result = await runWithContext(
      { requestId: "r-1", startedAt: 0, facilityId: "fac-1", actor },
      () => changePassword(actor, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: true }, ctx),
    );

    expect(result.revokedSessions).toBe(1);
    const after = db.state.users[0];
    expect(await verifyPassword(after?.passwordHash ?? "", NEW_PASSWORD)).toBe(true);
    // Newest first: the new hash, then the old history, capped.
    expect(after?.passwordHistory).toEqual([after?.passwordHash, oldHash].slice(0, 5));
    expect(after?.passwordChangedAt).toBeInstanceOf(Date);
    expect(after?.mustChangePassword).toBe(false);
    expect(after?.failedLoginCount).toBe(0);
    expect(s2.revokedAt).toBeInstanceOf(Date);
    expect(s2.revokedReason).toBe("password_changed");

    const audit = lastAudit();
    expect(audit?.action).toBe("auth.password_changed");
    expect(audit?.businessId).toBe("alice@meridian.example");
    expect(audit?.after).toMatchObject({ revokedSessions: 1 });
  });

  it("rejects a wrong current password before any policy check", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [fakeSession({ id: "s-1", userId: "u-1" })],
    });
    await expect(
      changePassword(actorFor({ sessionId: "s-1" }), { currentPassword: "wrong", newPassword: NEW_PASSWORD, revokeOtherSessions: true }, ctx),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_failed",
    });
  });

  it("rejects the current password itself", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [fakeSession({ id: "s-1", userId: "u-1" })],
    });
    await expect(
      changePassword(actorFor({ sessionId: "s-1" }), { currentPassword: PASSWORD, newPassword: PASSWORD, revokeOtherSessions: true }, ctx),
    ).rejects.toMatchObject({ status: 422, code: "unprocessable" });
  });

  it("rejects a password inside the reuse window", async () => {
    db.reset({
      users: [alice({ passwordHistory: [oldHash] })],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [fakeSession({ id: "s-1", userId: "u-1" })],
    });
    await expect(
      changePassword(actorFor({ sessionId: "s-1" }), { currentPassword: PASSWORD, newPassword: OLD_PASSWORD, revokeOtherSessions: true }, ctx),
    ).rejects.toMatchObject({
      status: 422,
      code: "unprocessable",
    });
  });

  it("rejects a password that fails the policy, naming the field", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [fakeSession({ id: "s-1", userId: "u-1" })],
    });
    await expect(
      changePassword(actorFor({ sessionId: "s-1" }), { currentPassword: PASSWORD, newPassword: WEAK_PASSWORD, revokeOtherSessions: true }, ctx),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_failed",
    });
  });

  it("leaves other sessions alone when told to", async () => {
    const s1 = fakeSession({ id: "s-1", userId: "u-1" });
    const s2 = fakeSession({ id: "s-2", userId: "u-1" });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [s1, s2],
    });
    const result = await runWithContext(
      { requestId: "r-1", startedAt: 0, facilityId: "fac-1", actor: actorFor({ sessionId: "s-1" }) },
      () => changePassword(actorFor({ sessionId: "s-1" }), { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: false }, ctx),
    );
    expect(result.revokedSessions).toBe(0);
    expect(s2.revokedAt).toBeNull();
  });
});

/* --------------------------------------------------------- switch facility */

describe("switchFacility", () => {
  it("mints a new session at the target, revokes the old, audits under the NEW facility", async () => {
    const s1 = fakeSession({ id: "s-1", userId: "u-1", facilityId: "fac-1" });
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true }), membership("fac-2")],
      sessions: [s1],
    });
    const actor = actorFor({ sessionId: "s-1" });

    const { session } = await runWithContext(
      // The ambient actor still points at fac-1 — the exact case that must NOT
      // leak into the fac-2 scope.
      { requestId: "r-1", startedAt: 0, facilityId: "fac-1", actor },
      () => switchFacility(actor, "fac-2", ctx),
    );

    expect(session.profile.facility.id).toBe("fac-2");
    const created = db.state.sessions.find((s) => s.id === session.profile.session.id);
    expect(created?.facilityId).toBe("fac-2");
    expect(created?.rotatedFromId).toBeNull();
    expect(s1.revokedAt).toBeInstanceOf(Date);
    expect(s1.revokedReason).toBe("facility_switched");

    const audit = lastAudit();
    expect(audit?.action).toBe("auth.facility_switched");
    expect(audit?.actorId).toBe("u-1");
    expect(audit?.facilityId).toBe("fac-2");
    expect(audit?.after).toEqual({ fromFacilityId: "fac-1", toFacilityId: "fac-2" });
  });

  it("answers 403 for a facility the user does not belong to", async () => {
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [fakeSession({ id: "s-1", userId: "u-1", facilityId: "fac-1" })],
    });
    await expect(switchFacility(actorFor({ sessionId: "s-1" }), "fac-2", ctx)).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });
  });
});

/* ------------------------------------------------------------ my sessions */

describe("listMySessions", () => {
  it("lists live sessions with the current flag and pagination envelope", async () => {
    const hour = 3_600_000;
    const t = Date.now();
    const live = { id: "s-live", userId: "u-1", lastUsedAt: new Date(t) };
    const other = { id: "s-other", userId: "u-1", lastUsedAt: new Date(t - hour) };
    const dead = { id: "s-dead", userId: "u-1", lastUsedAt: new Date(t), revokedAt: new Date(), revokedReason: "user_logout" };
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions: [fakeSession(live), fakeSession(other), fakeSession(dead)],
    });

    const page = await listMySessions(actorFor({ sessionId: "s-live" }), { limit: 50 });

    expect(page.data.map((s) => s.id)).toEqual(["s-live", "s-other"]);
    expect(page.data.find((s) => s.id === "s-live")?.current).toBe(true);
    expect(page.data.find((s) => s.id === "s-other")?.current).toBe(false);
    expect(page.meta.hasMore).toBe(false);
    expect(page.meta.nextCursor).toBeNull();
    expect(page.meta.limit).toBe(50);
  });

  it("pages with a keyset cursor in lastUsedAt-desc order", async () => {
    const hour = 3_600_000;
    const t = Date.now();
    const sessions = [
      fakeSession({ id: "s-new", userId: "u-1", lastUsedAt: new Date(t) }),
      fakeSession({ id: "s-mid", userId: "u-1", lastUsedAt: new Date(t - hour) }),
      fakeSession({ id: "s-old", userId: "u-1", lastUsedAt: new Date(t - 2 * hour) }),
    ];
    db.reset({
      users: [alice()],
      memberships: [membership("fac-1", { isDefault: true })],
      sessions,
    });
    const actor = actorFor({ sessionId: "s-old" });

    const page1 = await listMySessions(actor, { limit: 1 });
    expect(page1.data.map((s) => s.id)).toEqual(["s-new"]);
    expect(page1.meta.hasMore).toBe(true);
    const cursor1 = page1.meta.nextCursor;
    expect(cursor1).toBeTruthy();

    const page2 = await listMySessions(actor, { limit: 1, cursor: cursor1 ?? undefined });
    expect(page2.data.map((s) => s.id)).toEqual(["s-mid"]);
    const cursor2 = page2.meta.nextCursor;
    expect(cursor2).toBeTruthy();

    const page3 = await listMySessions(actor, { limit: 1, cursor: cursor2 ?? undefined });
    expect(page3.data.map((s) => s.id)).toEqual(["s-old"]);
    expect(page3.meta.hasMore).toBe(false);
    expect(page3.meta.nextCursor).toBeNull();
  });
});