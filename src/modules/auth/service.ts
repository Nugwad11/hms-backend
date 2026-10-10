/**
 * Auth service — every rule about *when* a session may exist.
 *
 * §4.2: the repository holds queries, this holds decisions. Everything here is a
 * policy — is this account usable, is it locked, may this token be exchanged, does
 * this password change end the other sessions — expressed as code rather than as a
 * column someone can forget to check.
 *
 * ## The five rules this file exists to enforce
 *
 *  1. **Login failures are indistinguishable.** No such user, wrong password,
 *     deleted account, inactive account, and a facility the user does not belong to
 *     all produce the same 401 with the same body. A hospital's staff directory is
 *     guessable from `firstname.lastname@hospital.org`, so any of them being
 *     distinguishable is a staff-enumeration oracle.
 *  2. **The one exception is deliberate.** A *correct* password on a *locked*
 *     account says so. The alternative locks the legitimate user into guessing,
 *     because they cannot tell "wrong password" from "wait 15 minutes". It leaks
 *     nothing to an attacker who does not already have the password.
 *  3. **Rotation carries the absolute ceiling.** A refresh issues a new row and
 *     revokes its predecessor in one transaction. The new row inherits
 *     `absoluteExpiresAt`; if it recomputed it from "now", the hard ceiling would be
 *     unreachable and the session would last forever.
 *  4. **Replay is theft.** Presenting a refresh token that has already been rotated
 *     revokes the whole chain. A rotating token is single-use; the only way a replay
 *     happens is that two parties hold it, and the safe reading is that the second
 *     one is an attacker.
 *  5. **MFA fails closed.** See the gap note in `repository.ts`.
 *
 * ## Transactions
 *
 * Login opens a transaction with an **explicit** facility id. `authenticate` has not
 * run — that is the point — so there is no ambient tenant for `withTenantTransaction`
 * to read, and the facility is only known after the memberships are read. The
 * membership is then re-read *inside* the transaction: reading it outside and acting
 * on it inside leaves a window in which an administrator revokes the membership and a
 * session is created anyway.
 *
 * The failure counter is the one transaction with **no** tenant, because a failed
 * login is the one write that happens before any facility is known — the whole point
 * of counting failures is to act on an unknown account. It runs on
 * `prisma.$transaction` directly (not `withTenantTransaction`, whose tenant GUC it
 * has no business setting); `User` is not RLS-scoped, so nothing is unscoped by it.
 *
 * ## The tenant scope (see `withFacility`)
 *
 * A transaction and a request scope are two different toys doing two different jobs:
 * the ALS is what `writeAudit` and the Prisma extension read, and the transaction is
 * what sets the `app.current_facility` GUC that the RLS policies read. `withFacility`
 * sets both. Passing the facility to only one of them is how you get a query that
 * scopes to nothing.
 */
import { env } from "../../config/env.js";
import {
  checkPasswordPolicy,
  fakeVerify,
  hashPassword,
  matchesPasswordHistory,
  needsRehash,
  verifyPassword,
  tokenDigest,
} from "../../platform/auth/crypto.js";
import { resolvePermissions } from "../../platform/auth/rbac.js";
import {
  issueAccessToken,
  issueRefreshToken,
  permissionFingerprint,
} from "../../platform/auth/tokens.js";
import { prisma } from "../../platform/db/prisma.js";
import {
  getContext,
  runWithContext,
  type Actor,
  type RequestContext,
} from "../../platform/db/request-context.js";
import { withTenantTransaction, type Tx } from "../../platform/db/transaction.js";
import {
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  UnauthorizedError,
  UnprocessableError,
  ValidationError,
} from "../../platform/errors/index.js";
import { writeAudit, type AuditRequestMeta } from "../../platform/audit/writer.js";
import { addDays, addHours, addMinutes } from "../../shared/datetime.js";
import { newId } from "../../shared/ids.js";
import {
  keysetWhere,
  toEnvelope,
  type Paginated,
  type SortField,
} from "../../shared/pagination.js";
import * as repo from "./repository.js";
import type {
  ChangePasswordInput,
  FacilityMembership,
  IssuedSession,
  LoginInput,
  MySessionsQuery,
  PasswordChangeResult,
  SessionProfile,
  SessionSummary,
  SessionUser,
} from "./schemas.js";

/* ------------------------------------------------------------------ reasons */

/**
 * `revoked_reason` vocabulary.
 *
 * Data, not a free string, because `GET /auth/sessions` and any future "sign out
 * everywhere" button have to distinguish "this device was rotated" from "an
 * administrator ended this session", and only a closed set can be queried.
 *
 * `refresh_rotated` is the load-bearing one: it is what tells `refresh()` that a
 * replayed token was already spent (rule 4) rather than logged out.
 */
export const REVOKE_REASONS = {
  ROTATED: "refresh_rotated",
  LOGOUT: "user_logout",
  PASSWORD_CHANGED: "password_changed",
  FACILITY_SWITCHED: "facility_switched",
  REFRESH_REPLAY: "refresh_replay_detected",
  EXPIRED: "expired",
} as const;

export type RevokeReason = (typeof REVOKE_REASONS)[keyof typeof REVOKE_REASONS];

/* ------------------------------------------------------------------ context */

/**
 * The request facts the service needs, passed in rather than read from `req`.
 *
 * Keeping it a plain object is what lets a non-HTTP caller — a script, a job, a
 * password-reset flow that mints a session — use every function here without
 * fabricating an Express request.
 */
export interface AuthRequestContext {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

/** The current request's facts, as `auth.router` reads them off `req`. */
export function contextFromRequest(input: {
  requestId: string;
  ip?: string | undefined;
  userAgent?: string | undefined;
}): AuthRequestContext {
  return {
    requestId: input.requestId,
    ipAddress: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  };
}

/* -------------------------------------------------------------------- login */

/**
 * Signs a user in.
 *
 * @throws `UnauthorizedError` for every credential failure, identically.
 * @throws `RateLimitError` when the account is locked out. Deliberate exception to
 *   rule 2 — see the file header.
 * @throws `UnprocessableError` when MFA is required and cannot be completed.
 */
export async function login(
  input: LoginInput,
  ctx: AuthRequestContext,
): Promise<{ session: IssuedSession; facilityId: string }> {
  const now = new Date();
  const email = input.email.trim().toLowerCase();

  const user = await repo.findUserByEmail(prisma, email);
  if (!user) {
    // Same cost as a real verification, so response time does not answer the
    // question the 401 is refusing to answer.
    await fakeVerify();
    throw invalidCredentials();
  }

  const passwordOk = await verifyPassword(user.passwordHash, input.password);

  if (!passwordOk) {
    // Checked *before* the increment so a locked account cannot have its counter
    // driven up by the retries it is already refusing.
    if (!isLocked(user, now)) await registerFailure(user, now);
    throw invalidCredentials();
  }

  // From here the password is right, so every answer below is safe to be specific.
  if (isLocked(user, now)) {
    throw new RateLimitError("This account is temporarily locked. Try again later.", {
      details: {
        reason: "account_locked",
        retryAfterSeconds: secondsUntil(user.lockedUntil, now),
      },
    });
  }

  // Uniform with the wrong-password branch on purpose: a deleted or inactive account
  // must not be confirmable, and the user who needs to know is already on the phone
  // to an administrator.
  if (user.deletedAt !== null || user.status !== "Active") {
    await registerFailure(user, now);
    throw invalidCredentials();
  }

  assertMfaAvailable(user);

  const memberships = await repo.findMemberships(prisma, user.id);
  const membership = chooseMembership(memberships, input.facility);

  const roleKeys = roleKeysOf(user);
  const permissions = resolvePermissions(roleKeys, grantedPermissionsOf(user));
  const profile = {
    user: toSessionUser(user),
    facility: {
      id: membership.facility.id,
      name: membership.facility.name,
      slug: membership.facility.slug,
      timezone: membership.facility.timezone,
      currency: membership.facility.currency,
    },
    roles: roleKeys,
    permissions: [...permissions].sort(),
    memberships: toMemberships(memberships),
  };

  const issued = await withFacility(ctx, membership.facility.id, async (tx) => {
    // Re-read inside the transaction. `UserFacility.active` is the thing an
    // administrator flips to offboard someone, and a session created from a stale
    // read outlives the offboarding by however long the request took.
    await assertMembershipActive(tx, user.id, membership.facility.id);

    const session = await mintSession({
      tx,
      userId: user.id,
      facilityId: membership.facility.id,
      roleKeys,
      permissions,
      subject: subjectOf(user),
      now,
      ctx,
      rotatedFromId: null,
      absoluteExpiresAt: absoluteCeiling(now),
    });

    // Cleared in the same transaction as the session, so a successful login and a
    // reset counter cannot be separated by a crash.
    await repo.clearFailedLogins(tx, user.id, now);

    // An Argon2 hash written with older parameters verifies correctly forever while
    // being cheaper to attack than the configuration now in force. Upgrading on the
    // one request that already proves possession of the plaintext is free.
    if (needsRehash(user.passwordHash)) {
      await repo.upgradeHash(tx, user.id, await hashPassword(input.password));
    }

    await writeAudit(
      tx,
      {
        action: "auth.login",
        entityType: "session",
        entityId: session.sessionId,
        businessId: user.email,
        after: { facilityId: membership.facility.id },
        // No ambient actor exists yet — login runs before `authenticate`, so there
        // is no context to read one from. See `actorIdFor` in audit/writer.ts.
        actorId: user.id,
        actorEmail: user.email,
      },
      auditMeta(ctx),
    );

    return session;
  });

  return {
    facilityId: membership.facility.id,
    session: {
      accessToken: issued.accessToken,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      tokenType: "Bearer",
      refreshToken: issued.refreshToken,
      mustChangePassword: passwordChangeIsDue(user, now),
      // Always false, and that is a real answer rather than a stub: every login that
      // reaches here has had all the factors it is going to have (see
      // `assertMfaAvailable`). `mfaEnabled` on the profile is the stored flag, which
      // is what the UI should show a "set up two-factor" prompt from.
      mfaRequired: false,
      profile: {
        ...profile,
        session: {
          id: issued.sessionId,
          issuedAt: now.toISOString(),
          expiresAt: issued.expiresAt.toISOString(),
          absoluteExpiresAt: issued.absoluteExpiresAt.toISOString(),
        },
      },
    },
  };
}

/* ------------------------------------------------------------------ refresh */

/**
 * Exchanges a refresh token for a new pair, revoking the old one.
 *
 * Two things happen in one transaction: the new session row and the revocation of
 * its predecessor. Splitting them would leave a window in which both tokens work,
 * which is exactly the window a stolen token is waiting for.
 */
export async function refresh(
  refreshToken: string,
  ctx: AuthRequestContext,
): Promise<{ session: IssuedSession; facilityId: string }> {
  const now = new Date();
  const session = await repo.findSessionByRefreshHash(prisma, tokenDigest(refreshToken));

  if (!session) {
    throw new UnauthorizedError("The session is no longer valid.", {
      details: { reason: "refresh_invalid" },
    });
  }

  if (session.revokedAt !== null) {
    // Rule 4 — why it was revoked decides what this means.
    throw await revokedSessionError(session, ctx);
  }

  if (session.absoluteExpiresAt <= now || session.expiresAt <= now) {
    await endSession(ctx, session, "expired");
    throw new UnauthorizedError("The session is no longer valid.", {
      details: {
        reason: session.absoluteExpiresAt <= now ? "session_absolute_timeout" : "session_idle_timeout",
      },
    });
  }

  const user = await repo.findUserById(prisma, session.userId);
  if (!user || user.deletedAt !== null || user.status !== "Active") {
    await endSession(ctx, session, "expired");
    throw new UnauthorizedError("The session is no longer valid.", {
      details: {
        reason: !user || user.deletedAt !== null ? "account_deleted" : "account_inactive",
      },
    });
  }

  assertMfaAvailable(user);

  // A password change revokes other sessions, so this should already be unreachable.
  // It is kept because "revoke every session" is a statement about rows that exist
  // at the time it runs, and a session created moments earlier by a concurrent login
  // is not one of them.
  if (user.passwordChangedAt !== null && user.passwordChangedAt > session.createdAt) {
    await endSession(ctx, session, "password_changed");
    throw new UnauthorizedError("Your password was changed. Sign in again.", {
      details: { reason: "credentials_changed" },
    });
  }

  const roleKeys = roleKeysOf(user);
  // Re-resolved rather than read from the old token: refresh is the point at which a
  // role change takes effect. `authenticate` rejects the stale access token with
  // `session_stale` and the client refreshes, which lands here.
  const permissions = resolvePermissions(roleKeys, grantedPermissionsOf(user));
  const memberships = await repo.findMemberships(prisma, user.id);
  if (!memberships.some((m) => m.facilityId === session.facilityId && m.active && m.facility.active)) {
    await endSession(ctx, session, "expired");
    throw new UnauthorizedError("Your access to this facility has been deactivated.", {
      details: { reason: "membership_inactive" },
    });
  }

  const facility = memberships.find((m) => m.facilityId === session.facilityId);
  /* c8 ignore next -- the guard above returned unless one of these matched */
  if (!facility) throw invalidCredentials();

  const issued = await withFacility(ctx, session.facilityId, async (tx) => {
    await assertMembershipActive(tx, user.id, session.facilityId);

    // Revoked first, then created, both in this transaction. `revokeSession` returns 0
    // if the row was already revoked — which the check above said it was not, and a
    // concurrent refresh would have made it so, in which case that request wins the
    // race and this one is the replay.
    const revoked = await repo.revokeSession(tx, session.id, REVOKE_REASONS.ROTATED, now);
    if (revoked === 0) {
      await revokeChain(tx, session.userId, session.facilityId, now);
      throw replayDetected(session.id);
    }

    return mintSession({
      tx,
      userId: user.id,
      facilityId: session.facilityId,
      roleKeys,
      permissions,
      subject: subjectOf(user),
      now,
      ctx,
      rotatedFromId: session.id,
      // Rule 3: inherited, never recomputed.
      absoluteExpiresAt: session.absoluteExpiresAt,
    });
  });

  return {
    facilityId: session.facilityId,
    session: {
      accessToken: issued.accessToken,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      tokenType: "Bearer",
      refreshToken: issued.refreshToken,
      mustChangePassword: passwordChangeIsDue(user, now),
      mfaRequired: false,
      profile: {
        user: toSessionUser(user),
        facility: {
          id: facility.facility.id,
          name: facility.facility.name,
          slug: facility.facility.slug,
          timezone: facility.facility.timezone,
          currency: facility.facility.currency,
        },
        roles: roleKeys,
        permissions: [...permissions].sort(),
        memberships: toMemberships(memberships),
        session: {
          id: issued.sessionId,
          issuedAt: now.toISOString(),
          expiresAt: issued.expiresAt.toISOString(),
          absoluteExpiresAt: issued.absoluteExpiresAt.toISOString(),
        },
      },
    },
  };
}

/* ------------------------------------------------------------------- logout */

/**
 * Ends the caller's own session.
 *
 * Scoped to *this* session, not all of them: "log out" means log out here. Ending
 * every session is what a password change is for, and it is a deliberate, visible
 * choice the user makes there.
 *
 * Idempotent, and reports nothing about whether the session was live.
 */
export async function logout(actor: Actor, ctx: AuthRequestContext): Promise<{ endedSessions: number }> {
  const now = new Date();

  // One transaction for one logical change: the revocation and its audit row are
  // `revokeSession` + `writeAudit` on the same client, and splitting them across two
  // transactions would let a crash between them record a sign-out that never took
  // effect.
  const endedSessions = await withFacility(ctx, actor.facilityId, async (tx) => {
    const count = await repo.revokeSession(tx, actor.sessionId, REVOKE_REASONS.LOGOUT, now);
    // Written whether or not a row changed: the *attempt* is the record, and a user
    // asking "did I sign out?" needs the answer even when the session had already
    // gone.
    await writeAudit(
      tx,
      {
        action: "auth.logout",
        entityType: "session",
        entityId: actor.sessionId,
        after: { wasLive: count === 1 },
      },
      auditMeta(ctx),
    );
    return count;
  });

  return { endedSessions };
}

/** Ends one of the caller's sessions, chosen from `GET /auth/sessions`. */
export async function revokeSessionById(
  actor: Actor,
  sessionId: string,
  ctx: AuthRequestContext,
): Promise<void> {
  const now = new Date();
  await withFacility(ctx, actor.facilityId, async (tx) => {
    const count = await repo.revokeSession(tx, sessionId, REVOKE_REASONS.LOGOUT, now);
    if (count === 0) {
      // Either it does not exist, it is not theirs, or it was already revoked. All
      // three are 404 — a distinct answer for "exists but is not yours" would turn
      // this into an oracle for guessing session ids, which are UUIDs in an audit
      // table an attacker may have partial sight of.
      throw new NotFoundError("Session", sessionId, {
        details: { sessionId: "not one of your live sessions" },
      });
    }
    await writeAudit(
      tx,
      { action: "auth.session_revoked", entityType: "session", entityId: sessionId },
      auditMeta(ctx),
    );
  });
}

/* --------------------------------------------------------------------- me */

/** The signed-in user's profile, rebuilt from the database rather than the token. */
export async function me(actor: Actor): Promise<SessionProfile> {
  const [user, memberships, session] = await Promise.all([
    repo.findUserById(prisma, actor.userId),
    repo.findMemberships(prisma, actor.userId),
    repo.findSessionById(prisma, actor.sessionId),
  ]);

  if (!user || !session) {
    throw new UnauthorizedError("The session is no longer valid.", {
      details: { reason: "session_not_found" },
    });
  }

  const facility = memberships.find((m) => m.facilityId === actor.facilityId);
  if (!facility) {
    throw new ForbiddenError("You are not a member of this facility.");
  }

  return {
    user: toSessionUser(user),
    facility: {
      id: facility.facility.id,
      name: facility.facility.name,
      slug: facility.facility.slug,
      timezone: facility.facility.timezone,
      currency: facility.facility.currency,
    },
    // Permissions come from the actor rather than a live resolve: `authenticate`
    // compared this exact set against the token's fingerprint a moment ago and
    // rejected the request if it differed, so resolving it again would be a second
    // identical query. Role keys, by contrast, are read from the live row — the
    // token's `rol` claim is display-only and `authenticate` does not compare it,
    // so the row is the only source that cannot drift.
    roles: roleKeysOf(user),
    permissions: [...actor.permissions].sort(),
    memberships: toMemberships(memberships),
    session: {
      id: session.id,
      issuedAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
    },
  };
}

/* --------------------------------------------------------- change password */

/**
 * Changes the caller's own password.
 *
 * `currentPassword` is required even though the caller holds a valid access token —
 * see `changePasswordSchema` for why. The three checks that follow it are in this
 * order deliberately: the *current* password decides whether the caller is
 * authorised at all, and policy or history rules must not be answerable by someone
 * who is not.
 */
export async function changePassword(
  actor: Actor,
  input: ChangePasswordInput,
  ctx: AuthRequestContext,
): Promise<PasswordChangeResult> {
  const now = new Date();
  const user = await repo.findUserById(prisma, actor.userId);
  if (!user || user.deletedAt !== null) {
    throw new UnauthorizedError("The session is no longer valid.", {
      details: { reason: "account_deleted" },
    });
  }

  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
    // Deliberately *not* routed through `registerFailure`. This is not a login, the
    // account is not under attack, and incrementing `failedLoginCount` here would
    // let anyone lock a colleague out by guessing at their password in a shared
    // office — an account-takeover primitive built out of a helpful-looking line.
    throw new ValidationError("The current password is not correct.", {
      details: { currentPassword: "does not match the password on this account" },
    });
  }

  const failures = checkPasswordPolicy(input.newPassword);
  if (Object.keys(failures).length > 0) {
    throw new ValidationError("The new password does not meet the policy.", {
      details: failures,
    });
  }

  if (await verifyPassword(user.passwordHash, input.newPassword)) {
    throw new UnprocessableError("The new password must be different from the current one.", {
      details: { newPassword: "must not be the password you are changing" },
    });
  }

  if (await matchesPasswordHistory(input.newPassword, user.passwordHistory)) {
    throw new UnprocessableError("That password has been used recently.", {
      details: {
        newPassword: `must not be any of the last ${env.PASSWORD_REUSE_HISTORY} passwords`,
      },
    });
  }

  const passwordHash = await hashPassword(input.newPassword);

  return withFacility(ctx, actor.facilityId, async (tx) => {
    await repo.replacePassword(
      tx,
      user.id,
      passwordHash,
      user.passwordHistory,
      env.PASSWORD_REUSE_HISTORY,
      now,
    );

    const revokedSessions = input.revokeOtherSessions
      ? await repo.revokeOtherSessions(tx, user.id, actor.sessionId, REVOKE_REASONS.PASSWORD_CHANGED, now)
      : 0;

    await writeAudit(
      tx,
      {
        action: "auth.password_changed",
        entityType: "user",
        entityId: user.id,
        businessId: user.email,
        before: { passwordChangedAt: user.passwordChangedAt?.toISOString() ?? null },
        after: { passwordChangedAt: now.toISOString(), revokedSessions },
      },
      auditMeta(ctx),
    );

    return { changedAt: now.toISOString(), revokedSessions };
  });
}

/* --------------------------------------------------------- switch facility */

/**
 * Moves the caller to another facility.
 *
 * A new session rather than a re-signed token, and the old one revoked. The facility
 * is pinned in the access token's `fac` claim and confirmed against
 * `sessions.facility_id` on every request, so there is no "switch" in the sense of
 * changing one field — there is a different session. Leaving the old one alive would
 * mean the refresh cookie still holds a session for a hospital the user has walked
 * out of.
 */
export async function switchFacility(
  actor: Actor,
  facilityId: string,
  ctx: AuthRequestContext,
): Promise<{ session: IssuedSession; facilityId: string }> {
  const now = new Date();
  const memberships = await repo.findMemberships(prisma, actor.userId);
  const target = memberships.find((m) => m.facilityId === facilityId);

  if (!target || !target.active || !target.facility.active) {
    // 403, not 404: the caller is authenticated and asking about *their own*
    // memberships, so there is no enumeration surface — but the facility does
    // exist, and saying so is what tells a user they have simply not been given
    // access yet.
    throw new ForbiddenError("You are not a member of that facility.", {
      details: { facilityId: "no active membership" },
    });
  }

  const user = await repo.findUserById(prisma, actor.userId);
  /* c8 ignore next -- a session implies a user, and both rows cascade together */
  if (!user) throw invalidCredentials();

  const roleKeys = roleKeysOf(user);
  // NOT facility-scoped: `user_roles` keys on `userId`+`roleId` only, so the
  // permission set is the same everywhere this user works. Flagged in
  // BUILD_STATUS.md — it is a schema decision, not one to paper over here.
  const permissions = resolvePermissions(roleKeys, grantedPermissionsOf(user));

  const issued = await withFacility(ctx, facilityId, async (tx) => {
    await assertMembershipActive(tx, user.id, facilityId);
    const session = await mintSession({
      tx,
      userId: user.id,
      facilityId,
      roleKeys,
      permissions,
      subject: subjectOf(user),
      now,
      ctx,
      rotatedFromId: null,
      absoluteExpiresAt: absoluteCeiling(now),
    });
    // The previous facility's session is ended here, in a transaction whose tenant is
    // the *new* facility. `sessions` is not RLS-scoped and carries an explicit
    // `facilityId` in its `where` for updates, so this is legal — and it is the only
    // place two tenants meet in one statement, which is why it is a deliberate
    // `revokeSession` with an explicit id rather than a tenant-scoped `updateMany`.
    await repo.revokeSession(tx, actor.sessionId, REVOKE_REASONS.FACILITY_SWITCHED, now);

    // The ambient actor is deliberately NOT carried into this scope — it points at
    // the old facility, and the Prisma extension resolves the tenant as
    // `actor.facilityId ?? facilityId`, so the old facility would win and this
    // audit row would chain under the wrong tenant. That is why the switcher is
    // named explicitly here instead of left to the context.
    await writeAudit(
      tx,
      {
        action: "auth.facility_switched",
        entityType: "session",
        entityId: session.sessionId,
        actorId: actor.userId,
        actorEmail: actor.email,
        after: { fromFacilityId: actor.facilityId, toFacilityId: facilityId },
      },
      auditMeta(ctx),
    );

    return session;
  });

  return {
    facilityId,
    session: {
      accessToken: issued.accessToken,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      tokenType: "Bearer",
      refreshToken: issued.refreshToken,
      mustChangePassword: passwordChangeIsDue(user, now),
      mfaRequired: false,
      profile: {
        user: toSessionUser(user),
        facility: {
          id: target.facility.id,
          name: target.facility.name,
          slug: target.facility.slug,
          timezone: target.facility.timezone,
          currency: target.facility.currency,
        },
        roles: roleKeys,
        permissions: [...permissions].sort(),
        memberships: toMemberships(memberships),
        session: {
          id: issued.sessionId,
          issuedAt: now.toISOString(),
          expiresAt: issued.expiresAt.toISOString(),
          absoluteExpiresAt: issued.absoluteExpiresAt.toISOString(),
        },
      },
    },
  };
}

/* ------------------------------------------------------------ my sessions */

/** `GET /auth/sessions` — where this account is signed in. */
const SESSION_SORT: readonly SortField[] = [
  { field: "lastUsedAt", direction: "desc" },
  { field: "id", direction: "desc" },
];

export async function listMySessions(
  actor: Actor,
  query: MySessionsQuery,
): Promise<Paginated<SessionSummary>> {
  const now = new Date();
  const base: Record<string, unknown> = {
    // Live only. A user looking for "a session I don't recognise" is not helped by a
    // list padded with the twenty dead sessions their own rotation created.
    revokedAt: null,
    expiresAt: { gt: now },
    absoluteExpiresAt: { gt: now },
  };
  const where = keysetWhere(base, SESSION_SORT, query.cursor) ?? base;

  const rows = await repo.listUserSessions(prisma, actor.userId, query.limit + 1, where);

  const envelope = toEnvelope({
    rows,
    limit: query.limit,
    orderBy: [...SESSION_SORT],
    sortValuesOf: (row) => [row.lastUsedAt.toISOString(), row.id],
  });

  return {
    data: envelope.data.map((row) => ({
      id: row.id,
      // The one field a client cannot derive, and the one it needs: which of these
      // rows is the request being answered on, so it does not render "revoke this" on
      // the session it is using.
      current: row.id === actor.sessionId,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    })),
    meta: envelope.meta,
  };
}

/* ---------------------------------------------------------------- internals */

interface MintedSession {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  absoluteExpiresAt: Date;
}

/** The identity an access token's `email`/`name` claims carry. */
interface TokenSubject {
  email: string;
  name: string;
}

/**
 * Writes a session row and mints the access token for it.
 *
 * The row is written first. If the insert fails there is no token; if the token
 * failed first there would be a credential in a log buffer for a session that does
 * not exist.
 */
async function mintSession(input: {
  tx: Tx;
  userId: string;
  facilityId: string;
  roleKeys: string[];
  permissions: ReadonlySet<string>;
  subject: TokenSubject;
  now: Date;
  ctx: AuthRequestContext;
  rotatedFromId: string | null;
  absoluteExpiresAt: Date;
}): Promise<MintedSession> {
  const sessionId = newId();
  const refreshToken = issueRefreshToken();
  const expiresAt = addHours(input.now, env.SESSION_IDLE_TTL_HOURS);

  await repo.createSession(input.tx, {
    id: sessionId,
    userId: input.userId,
    facilityId: input.facilityId,
    // Hashed, so a database dump cannot be replayed against `POST /auth/refresh`.
    refreshTokenHash: tokenDigest(refreshToken),
    rotatedFromId: input.rotatedFromId,
    ipAddress: input.ctx.ipAddress,
    userAgent: input.ctx.userAgent,
    expiresAt,
    absoluteExpiresAt: input.absoluteExpiresAt,
  });

  const accessToken = await issueAccessToken({
    sub: input.userId,
    fac: input.facilityId,
    // The `sid` claim is the row's id — `authenticate` asserts
    // `sessions.id = claims.sid` — so it is generated exactly once here and handed
    // to both the row and the token. A second `crypto.randomUUID()` somewhere down
    // the mint path would produce a session that is permanently unverifiable.
    sid: sessionId,
    rol: input.roleKeys,
    pv: permissionFingerprint(input.permissions),
    email: input.subject.email,
    name: input.subject.name,
  });

  return {
    sessionId,
    accessToken,
    refreshToken,
    expiresAt,
    absoluteExpiresAt: input.absoluteExpiresAt,
  };
}

/**
 * The hard ceiling for a brand-new session.
 *
 * `min(SESSION_ABSOLUTE_TTL_HOURS, REFRESH_TOKEN_ABSOLUTE_TTL_DAYS)` because §5.2
 * specifies both and neither is a typo: the first in hours, the second in days, both
 * about how long a session may live. Taking the smaller means the tighter of the two
 * stated intentions wins, and a deployment that lowers either gets the effect it
 * configured without reading this comment.
 *
 * `REFRESH_TOKEN_TTL_DAYS` is **not** used, and that is deliberate rather than an
 * oversight. It reads like "how long one refresh token is good for", but a refresh
 * token here is single-use: it is consumed the first time it is presented, so its
 * remaining validity is bounded by the session's own `expiresAt` and
 * `absoluteExpiresAt`, which are both checked. Any third lifetime derived from it
 * would be a number that could disagree with the columns that are enforced.
 */
function absoluteCeiling(now: Date): Date {
  const hours = addHours(now, env.SESSION_ABSOLUTE_TTL_HOURS);
  const days = addDays(now, env.REFRESH_TOKEN_ABSOLUTE_TTL_DAYS);
  return hours.getTime() <= days.getTime() ? hours : days;
}

/** Rule 2 — one failure response, whatever the cause. */
function invalidCredentials(): UnauthorizedError {
  return new UnauthorizedError("The email address or password is incorrect.", {
    details: { reason: "invalid_credentials" },
  });
}

/**
 * Rule 4 — a rotated token presented again.
 *
 * `@throws` is how this function is used; it exists to give the branch a name in the
 * stack trace above rather than an inline literal.
 */
function replayDetected(presentedSessionId: string): UnauthorizedError {
  return new UnauthorizedError("This session has been ended. Sign in again.", {
    details: { reason: "refresh_replay", sessionId: presentedSessionId },
  });
}

/**
 * A revoked refresh token: what it means depends entirely on *why* it was revoked.
 *
 * `refresh_rotated` means this exact token was already spent, and the only way that
 * happens is a second holder. Everything else — a sign-out, a password change, an
 * offboarding — is an ordinary end, reported as one.
 *
 * Returns the error to throw rather than throwing it, so the helper has one job and
 * the `throw` sits where a reader is looking for one. A `Promise<never>` return
 * would make every line after the `await` unreachable in the type system's eyes.
 */
async function revokedSessionError(session: repo.SessionRow, ctx: AuthRequestContext): Promise<UnauthorizedError> {
  if (session.revokedReason !== REVOKE_REASONS.ROTATED) {
    return new UnauthorizedError("The session is no longer valid.", {
      details: { reason: "session_revoked" },
    });
  }

  await withFacility(ctx, session.facilityId, async (tx) => {
    await revokeChain(tx, session.userId, session.facilityId, new Date());
    await writeAudit(
      tx,
      {
        action: "auth.session_revoked",
        entityType: "session",
        entityId: session.id,
        // No ambient actor exists: `/auth/refresh` is public. Named explicitly so
        // the row answers "whose session was this".
        actorId: session.userId,
        after: {
          reason: REVOKE_REASONS.REFRESH_REPLAY,
          rotatedFromId: session.rotatedFromId,
          emergencyOverride: false,
        },
      },
      auditMeta(ctx),
    );
  });

  return replayDetected(session.id);
}

/**
 * Ends every live session of one user at one facility.
 *
 * Scoped to the facility on purpose. Revoking "all of this user's sessions" across
 * every hospital they work at is a much larger action than the event justifies: a
 * replayed token on facility A is evidence about facility A, and ending their
 * session at facility B is collateral damage on another tenant.
 */
function revokeChain(tx: Tx, userId: string, facilityId: string, at: Date): Promise<number> {
  return repo.revokeOtherSessions(tx, userId, null, REVOKE_REASONS.REFRESH_REPLAY, at, facilityId);
}

/** Ends an expired or otherwise dead session and records why. */
async function endSession(ctx: AuthRequestContext, session: repo.SessionRow, reason: string): Promise<void> {
  await withFacility(ctx, session.facilityId, async (tx) => {
    await repo.revokeSession(tx, session.id, reason, new Date());
    await writeAudit(
      tx,
      {
        action: "auth.session_revoked",
        entityType: "session",
        entityId: session.id,
        // Public endpoint, no ambient actor — see `revokedSessionError`.
        actorId: session.userId,
        after: { reason },
      },
      auditMeta(ctx),
    );
  });
}

/** Rule 5 — MFA cannot be completed, so MFA-required logins do not happen. */
function assertMfaAvailable(user: repo.UserForSession): void {
  if (!user.mfaEnabled && !env.MFA_REQUIRED) return;
  throw new UnprocessableError(
    "This account requires multi-factor authentication, which this deployment cannot complete.",
    {
      details: {
        reason: "mfa_required",
        mfaEnabled: user.mfaEnabled,
        // Naming the gap is more useful than a bare refusal: the operator reading this
        // at 07:00 needs to know it is a missing column, not a wrong password.
        gap: "MFA is not implemented; see src/modules/auth/repository.ts for the schema change it needs.",
      },
    },
  );
}

/**
 * Records a failure, applying the lock on the same statement.
 *
 * Runs on the ambient client in a small transaction of its own, *not* inside a
 * tenant scope: a failed login is the one write that happens before any facility is
 * known, and `User` is not RLS-scoped, so there is no tenant to set and nothing
 * unscoped by the omission.
 */
async function registerFailure(user: repo.UserForSession, now: Date): Promise<void> {
  await prisma.$transaction((tx) =>
    repo.recordFailedLogin(tx, user.id, {
      // `registerFailure` is only reached when `isLocked(user, now)` is false, so a
      // non-null `lockedUntil` at this point is one that has already expired: the
      // account served its penalty and the count starts again. This is the schema's
      // only boundary for the sliding `LOGIN_WINDOW_MINUTES` window — see the gap
      // note in repository.ts.
      restart: user.lockedUntil !== null,
      lockThreshold: env.LOGIN_MAX_FAILED_ATTEMPTS,
      lockUntil: addMinutes(now, env.LOGIN_LOCKOUT_MINUTES),
    }),
  );
}

function isLocked(user: repo.UserForSession, now: Date): boolean {
  return user.lockedUntil !== null && user.lockedUntil > now;
}

function secondsUntil(until: Date | null, now: Date): number {
  if (until === null) return 0;
  return Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
}

/** The facility whose transaction to open, or `undefined` when there is none. */
function chooseMembership(
  memberships: readonly repo.MembershipRow[],
  requested: string | undefined,
): repo.MembershipRow {
  const usable = memberships.filter((m) => m.active && m.facility.active);

  if (requested !== undefined) {
    const match = usable.find((m) => m.facilityId === requested);
    // Same answer as a wrong password: naming a facility the user does not belong to
    // confirms which facilities exist, and staff emails are guessable.
    if (!match) throw invalidCredentials();
    return match;
  }

  const preferred = usable.find((m) => m.isDefault) ?? usable[0];
  if (!preferred) {
    // The password was correct, so this is not an enumeration risk — it is an
    // offboarding that missed the membership row, and "no active facility" says so
    // in words an administrator can act on.
    throw new ForbiddenError("Your account has no active facility.", {
      details: { reason: "no_active_membership" },
    });
  }
  return preferred;
}

/** Re-reads one membership inside the transaction that acts on it. */
async function assertMembershipActive(tx: Tx, userId: string, facilityId: string): Promise<void> {
  const memberships = await repo.findMemberships(tx, userId);
  const membership = memberships.find((m) => m.facilityId === facilityId);
  if (!membership || !membership.active || !membership.facility.active) {
    throw invalidCredentials();
  }
}

/**
 * Whether the user must choose a new password before doing anything else.
 *
 * `mustChangePassword` is an administrator's instruction (admin-provisioned accounts,
 * a policy reset) and always wins. `passwordExpiresAt` is the rotation policy, and it
 * is *additive* rather than an override: a change that resets the clock on the expiry
 * column would let a user who rotates on the last possible day extend themselves, and
 * the resulting session would then be refused by nothing.
 */
function passwordChangeIsDue(user: repo.UserForSession, now: Date): boolean {
  if (user.mustChangePassword) return true;
  return user.passwordExpiresAt !== null && user.passwordExpiresAt <= now;
}

function subjectOf(user: repo.UserForSession): TokenSubject {
  return { email: user.email, name: displayNameOf(user) };
}

function displayNameOf(user: repo.UserForSession): string {
  return [user.firstName, user.lastName].filter(Boolean).join(" ");
}

function toSessionUser(user: repo.UserForSession): SessionUser {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    displayName: displayNameOf(user),
    title: user.title,
    speciality: user.speciality,
    status: user.status,
    mustChangePassword: user.mustChangePassword,
    mfaEnabled: user.mfaEnabled,
  };
}

function toMemberships(memberships: readonly repo.MembershipRow[]): FacilityMembership[] {
  return memberships.map((m) => ({
    facilityId: m.facilityId,
    facilityName: m.facility.name,
    facilitySlug: m.facility.slug,
    isDefault: m.isDefault,
  }));
}

function roleKeysOf(user: repo.UserForSession): string[] {
  return user.roleBindings.flatMap((binding) => (binding.role ? [binding.role.key] : []));
}

function grantedPermissionsOf(user: repo.UserForSession): string[] {
  return user.roleBindings.flatMap((binding) =>
    (binding.role?.rolePermissions ?? []).map((rp) => rp.permission.key),
  );
}

/**
 * Runs `fn` in a transaction whose tenant is `facilityId`, inside a request context.
 *
 * The scope is **synthesised**, not blindly inherited: `/auth/login` runs before
 * `authenticate`, so there is often nothing to inherit at all. What *is* carried
 * forward is the request's identity — the real `requestId` and the audit tags — so
 * audit rows written inside carry the same id as the access log for the request that
 * caused them.
 *
 * The ambient actor is carried forward **only when it already belongs to
 * `facilityId`**. Login and refresh have no actor; logout and a password change have
 * one that matches. The one deliberate mismatch is `switchFacility`, whose scope is
 * the *new* facility while the actor points at the old one: the Prisma extension
 * resolves the tenant as `context.actor.facilityId ?? context.facilityId`, so an
 * inherited actor would silently claim the old facility for every statement in the
 * transaction, including the audit row — the old facility's chain, not the new one's.
 * `switchFacility` therefore names the actor explicitly on its audit entry instead.
 *
 * `runWithContext` and `withTenantTransaction` are two different scopes doing two
 * different jobs: the ALS is what `writeAudit` and the Prisma extension read, and the
 * transaction is what sets the `app.current_facility` GUC that the RLS policies read.
 * Passing the facility to only one of them is how you get a query that scopes to
 * nothing.
 */
function withFacility<T>(
  ctx: AuthRequestContext,
  facilityId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const ambient = getContext();
  const actor =
    ambient?.actor !== undefined && ambient.actor.facilityId === facilityId ? ambient.actor : undefined;
  const scoped: RequestContext = {
    requestId: ambient?.requestId ?? ctx.requestId,
    startedAt: ambient?.startedAt ?? Date.now(),
    facilityId,
    ...(ambient?.tags === undefined ? {} : { tags: ambient.tags }),
    ...(actor === undefined ? {} : { actor }),
  };
  return runWithContext(scoped, () => withTenantTransaction(fn, { facilityId }));
}

function auditMeta(ctx: AuthRequestContext): AuditRequestMeta {
  return {
    requestId: ctx.requestId,
    // The spreads are the `exactOptionalPropertyTypes` idiom: an optional property
    // is *absent*, not `undefined`, so `null` inputs are expressed by omitting the
    // key rather than assigning `undefined` to it.
    ...(ctx.ipAddress === null ? {} : { ipAddress: ctx.ipAddress }),
    ...(ctx.userAgent === null ? {} : { userAgent: ctx.userAgent }),
  };
}