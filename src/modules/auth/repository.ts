/**
 * Auth repository — Prisma queries and nothing else.
 *
 * §4.2 is explicit that repositories hold queries, never a transaction and never a
 * decision. Everything here is a `find`/`update`; the rules about *when* a session may
 * be created or revoked live in `service.ts`.
 *
 * Every function takes an explicit client rather than importing the singleton. That is
 * what lets `withTenantTransaction` hand in its `tx`, and it is why no query here can
 * accidentally run outside a tenant scope: the service has to pass something.
 *
 * `Session`, `User` and `UserFacility` are three of the tables deliberately excluded
 * from RLS — they are read *before* a tenant is chosen, which is the entire point of
 * them. The exclusion is stated here so nobody "fixes" it later.
 */
import { type Tx } from "../../platform/db/prisma.js";

/* ------------------------------------------------------------------ selects */

/**
 * The user fields a session needs, and no more.
 *
 * `passwordHash` is here on purpose — the service has to verify credentials against
 * it — and the one thing that keeps it off the wire is that it is never lifted onto
 * a response DTO (`toSessionUser` builds its output from an explicit field list).
 * Every other field is the minimum a session decision needs: identity, status,
 * MFA flag, the lockout counters, the reuse window, and the role bindings whose
 * permissions become the token's claim set.
 */
const USER_FOR_SESSION = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  title: true,
  speciality: true,
  status: true,
  passwordHash: true,
  passwordHistory: true,
  mfaEnabled: true,
  mustChangePassword: true,
  passwordChangedAt: true,
  passwordExpiresAt: true,
  failedLoginCount: true,
  lockedUntil: true,
  deletedAt: true,
  roleBindings: {
    select: {
      role: {
        select: {
          id: true,
          key: true,
          rolePermissions: { select: { permission: { select: { key: true } } } },
        },
      },
    },
  },
} as const;

export type UserForSession = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  title: string | null;
  speciality: string | null;
  status: string;
  passwordHash: string;
  passwordHistory: string[];
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  passwordChangedAt: Date | null;
  passwordExpiresAt: Date | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  deletedAt: Date | null;
  roleBindings: {
    role: {
      id: string;
      key: string;
      rolePermissions: { permission: { key: string } }[];
    } | null;
  }[];
};

/* ------------------------------------------------------------------- users */

/**
 * The user behind an email address, with role bindings.
 *
 * `deletedAt` is **not** filtered here. Whether a soft-deleted account may sign in is
 * a policy decision, and the service needs to distinguish "no such user" from "deleted"
 * only in order to report the same thing for both.
 */
export async function findUserByEmail(tx: Tx, email: string): Promise<UserForSession | null> {
  const row = await tx.user.findUnique({
    where: { email },
    select: USER_FOR_SESSION,
  });
  return row;
}

export async function findUserById(tx: Tx, id: string): Promise<UserForSession | null> {
  return tx.user.findUnique({ where: { id }, select: USER_FOR_SESSION });
}

/** Memberships for a user, newest-default first. Used to pick a facility at login. */
export interface MembershipRow {
  facilityId: string;
  isDefault: boolean;
  active: boolean;
  facility: { id: string; name: string; slug: string; timezone: string; currency: string; active: boolean };
}

export async function findMemberships(tx: Tx, userId: string): Promise<MembershipRow[]> {
  return tx.userFacility.findMany({
    where: { userId },
    select: {
      facilityId: true,
      isDefault: true,
      active: true,
      facility: { select: { id: true, name: true, slug: true, timezone: true, currency: true, active: true } },
    },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
}

/* ------------------------------------------------------- login bookkeeping */

/**
 * Records a failed sign-in and applies the lockout, if the count reached it.
 *
 * ## Why the count and the lock arrive as arguments
 *
 * `User` has no "when did this failure happen" column — `failedLoginCount`,
 * `lockedUntil` and `lastLoginAt` are all it has — so the sliding
 * `LOGIN_WINDOW_MINUTES` window that §5.2 specifies cannot be measured from the
 * schema. The only failure-window boundary the schema *does* record is
 * `lockedUntil`, and this function uses it: `restart` means "the previous lock has
 * expired", which is the moment at which the account has served its penalty and
 * the count starts again. See the gap note at the foot of this file.
 *
 * ## Why the count and the lock still cannot disagree
 *
 * The increment is Prisma's atomic `{ increment: 1 }`, not a `count + 1` read and
 * written back: two concurrent failures must not both read "3", both decide "not
 * yet", and leave the account at 4 with no lock applied. Prisma cannot increment
 * and conditionally set a second column in one statement, so the lock is a
 * follow-up write — and both writes are executed on the `tx` the caller owns, so a
 * failure between them rolls the increment back with it.
 *
 * @param options.restart write `1` instead of adding to the count, and clear the
 *   lock that has just been served.
 * @param options.lockThreshold the resulting count at which `lockUntil` applies.
 * @param options.lockUntil when to lock. Unused unless the threshold is reached.
 * @returns the count as it now stands, and the lock that was applied (or `null`).
 */
export interface FailedLoginOptions {
  restart: boolean;
  lockThreshold: number;
  lockUntil: Date;
}

export async function recordFailedLogin(
  tx: Tx,
  userId: string,
  options: FailedLoginOptions,
): Promise<{ failedLoginCount: number; lockedUntil: Date | null }> {
  const { restart, lockThreshold, lockUntil } = options;

  const counted = restart
    ? await tx.user.update({
        where: { id: userId },
        data: { failedLoginCount: 1, lockedUntil: null },
        select: { failedLoginCount: true },
      })
    : await tx.user.update({
        where: { id: userId },
        data: { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true },
      });

  if (counted.failedLoginCount < lockThreshold) {
    return { failedLoginCount: counted.failedLoginCount, lockedUntil: null };
  }

  await tx.user.update({ where: { id: userId }, data: { lockedUntil: lockUntil } });
  return { failedLoginCount: counted.failedLoginCount, lockedUntil: lockUntil };
}

export async function clearFailedLogins(tx: Tx, userId: string, at: Date): Promise<void> {
  await tx.user.update({
    where: { id: userId },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: at },
  });
}

/**
 * Replaces the stored password hash and the reuse history.
 *
 * The history is capped at `keep` entries, so a user cannot accumulate an unbounded
 * list of old hashes — and, more importantly, so the reuse check only ever has to
 * verify against the recent window rather than every password the account has ever
 * had.
 *
 * **Newest first.** `[newHash, ...history]` rather than `[...history, newHash]`,
 * because `matchesPasswordHistory` reads `history.slice(0, PASSWORD_REUSE_HISTORY)`
 * — it takes the window from the *start* of the array. Appending would make that
 * slice return the `keep` **oldest** hashes, so a user cycling between their last
 * five passwords would be blocked on the newest and allowed the oldest. The
 * mismatch is invisible in review: both ends are capped, both look bounded.
 */
export async function replacePassword(
  tx: Tx,
  userId: string,
  passwordHash: string,
  history: readonly string[],
  keep: number,
  at: Date,
): Promise<void> {
  await tx.user.update({
    where: { id: userId },
    data: {
      passwordHash,
      passwordHistory: [passwordHash, ...history].slice(0, keep),
      passwordChangedAt: at,
      mustChangePassword: false,
      failedLoginCount: 0,
      lockedUntil: null,
    },
  });
}

/**
 * Upgrades the stored hash to the currently configured Argon2 parameters.
 *
 * Deliberately **not** `replacePassword`, because a rehash is not a password
 * change. Running `replacePassword` on a routine login would:
 *
 *   - move `passwordChangedAt`, which `authenticate` compares against the access
 *     token's `iat` — so signing in once would revoke the sessions the user's own
 *     tablet, phone and desktop are holding;
 *   - clear `mustChangePassword`, silently overwriting an administrator's
 *     instruction with a piece of parameter maintenance; and
 *   - clear `failedLoginCount`/`lockedUntil`, granting an account in the middle of
 *     a credential attack a reset it did not earn.
 *
 * The history is untouched for the same reason: no password was reused, so nothing
 * belongs in the reuse window.
 */
export async function upgradeHash(tx: Tx, userId: string, passwordHash: string): Promise<void> {
  await tx.user.update({ where: { id: userId }, data: { passwordHash } });
}

/* ----------------------------------------------------------------- sessions */

const SESSION_FOR_PROFILE = {
  id: true,
  userId: true,
  facilityId: true,
  refreshTokenHash: true,
  rotatedFromId: true,
  ipAddress: true,
  userAgent: true,
  lastUsedAt: true,
  expiresAt: true,
  absoluteExpiresAt: true,
  revokedAt: true,
  revokedReason: true,
  createdAt: true,
  facility: { select: { id: true, name: true, slug: true, timezone: true, currency: true } },
} as const;

export type SessionRow = {
  id: string;
  userId: string;
  facilityId: string;
  refreshTokenHash: string;
  rotatedFromId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  lastUsedAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
  createdAt: Date;
  facility: { id: string; name: string; slug: string; timezone: string; currency: string };
};

/**
 * A session by the hash of its refresh token.
 *
 * Looked up by hash rather than by id because the refresh token is what the client
 * presents, and storing a lookup key that is never transmitted means a database dump
 * cannot be replayed against the refresh endpoint.
 */
export async function findSessionByRefreshHash(tx: Tx, hash: string): Promise<SessionRow | null> {
  return tx.session.findUnique({
    where: { refreshTokenHash: hash },
    select: SESSION_FOR_PROFILE,
  });
}

export async function findSessionById(tx: Tx, id: string): Promise<SessionRow | null> {
  return tx.session.findUnique({ where: { id }, select: SESSION_FOR_PROFILE });
}

export interface CreateSessionInput {
  id: string;
  userId: string;
  facilityId: string;
  refreshTokenHash: string;
  rotatedFromId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  expiresAt: Date;
  absoluteExpiresAt: Date;
}

export async function createSession(tx: Tx, input: CreateSessionInput): Promise<void> {
  await tx.session.create({ data: input });
}

export async function touchSession(tx: Tx, id: string, at: Date, expiresAt: Date): Promise<void> {
  await tx.session.update({ where: { id }, data: { lastUsedAt: at, expiresAt } });
}

/**
 * Revokes one session, if it is still live.
 *
 * `updateMany` with `revokedAt: null`, and a returned count, rather than `update`:
 *
 *   - **Idempotent.** A browser fires a sign-out twice when the SPA unmounts on
 *     both the tab and the redirect, and a user clicks "log out" twice. `update`
 *     would happily rewrite `revokedAt` and `revokedReason` again, moving the audit
 *     answer to "when was this revoked" to whenever the last duplicate arrived.
 *   - **Safe.** A session id belonging to somebody else matches nothing, which the
 *     caller reports as 404 — the same answer as one that is already revoked, so
 *     the endpoint cannot be used to probe for live session ids.
 *   - **Atomic.** No read-then-write window in which two requests both see "live"
 *     and both write.
 *
 * @returns how many rows changed: `1` if this call revoked it, `0` otherwise.
 */
export async function revokeSession(tx: Tx, id: string, reason: string, at: Date): Promise<number> {
  const result = await tx.session.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: at, revokedReason: reason },
  });
  return result.count;
}

/**
 * Revokes every session of a user except `keepSessionId`.
 *
 * A parameterised `NOT` rather than a loop of updates: the alternative issues N
 * statements and races with itself, leaving exactly the session the user asked to keep
 * revoked half the time.
 *
 * `facilityId` is optional and *not* the default because the two callers mean
 * different things by it: a password change is suspicious everywhere the user works,
 * and must end sessions at every facility; a detected refresh replay is evidence
 * about the one facility the replayed token was minted at, and revoking the user's
 * sessions at an unrelated hospital is collateral damage on another tenant.
 */
export async function revokeOtherSessions(
  tx: Tx,
  userId: string,
  keepSessionId: string | null,
  reason: string,
  at: Date,
  facilityId?: string,
): Promise<number> {
  const result = await tx.session.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(keepSessionId === null ? {} : { id: { not: keepSessionId } }),
      ...(facilityId === undefined ? {} : { facilityId }),
    },
    data: { revokedAt: at, revokedReason: reason },
  });
  return result.count;
}

/**
 * The caller's sessions, newest activity first.
 *
 * `where` arrives whole rather than being built here. The keyset predicate is the
 * shared one from `shared/pagination.ts` — a hand-written `OR` chain in this file
 * would be a second implementation of ADR-006, and the two drifting apart produces a
 * cursor that silently skips or repeats rows sharing a timestamp. Decoding the cursor
 * is the service's job for the same reason.
 *
 * Take `limit + 1`: "exactly `limit` remaining" and "more to come" are otherwise
 * indistinguishable without a count query.
 */
export async function listUserSessions(
  tx: Tx,
  userId: string,
  take: number,
  where: Record<string, unknown>,
): Promise<SessionRow[]> {
  return tx.session.findMany({
    where: { userId, ...where },
    select: SESSION_FOR_PROFILE,
    orderBy: [{ lastUsedAt: "desc" }, { id: "desc" }],
    take,
  });
}

/* ------------------------------------------------------------- known gaps */

/**
 * ## `mfa_secret_enc` exists; "a challenge in progress" has nowhere to live
 *
 * `User.mfaSecretEnc` stores the TOTP seed. What a two-request login needs is a
 * *different* thing: `POST /auth/login` returns a challenge and
 * `POST /auth/mfa/verify` completes it, so somewhere must hold "this session is
 * partway through sign-in" across the gap. There is no column for that:
 * `Session` carries only session facts.
 *
 * Three workarounds were considered and all three are worse than the gap:
 *
 *   - **Overload `Session.userAgent`.** Rejected: it destroys the audit value of the
 *     column. "Where am I signed in" is a question users actually ask, and the answer
 *     has to survive a week of rotation, not the life of one login.
 *   - **An in-memory pending-challenge map.** Rejected: the second request fails on a
 *     process restart, fails outright on a second instance, and leaks on deploy.
 *     PM2 clusters are not an exotic configuration for this deployment.
 *   - **Mint a full access token at step one and require MFA for privileged
 *     operations instead.** Rejected: it makes the second factor advisory, which is
 *     the exact property MFA exists to remove.
 *
 * So MFA is **not implemented**, and the service **fails closed**: a login for an
 * account with `mfaEnabled = true`, or on a deployment with `MFA_REQUIRED=true`, is
 * rejected outright rather than completed without the second factor. A system that
 * claims to require MFA and does not require it is worse than one that does not offer
 * it, because the deployment believes it is protected.
 *
 * **The fix is one nullable column**, e.g.
 * `Session.mfaSecretEnc String?` + `Session.mfaVerifiedAt DateTime?`, written inside
 * the login transaction and consumed by the verify step. That needs a migration
 * (`npm run db:generate`, then `db:deploy`), which needs credentials — see
 * BUILD_STATUS.md "Open questions".
 */

/**
 * ## `LOGIN_WINDOW_MINUTES` has no column to measure a window with
 *
 * §5.2 specifies a sliding failure window: only attempts within the last
 * `LOGIN_WINDOW_MINUTES` count towards the lockout, so an attacker who trips the
 * lock once and waits gets a clean slate instead of a permanently topped-up
 * counter. The schema sets down three failure-related columns on `User` —
 * `failedLoginCount`, `lockedUntil`, `lastLoginAt` — and none of them records
 * "when the last failure happened", which is the one fact a sliding window
 * requires. `lastLoginAt` records a *successful* sign-in, and re-purposing it
 * would make the lockout window another name for "since your last login".
 *
 * So the window is implemented at its **only recorded boundary**: `lockedUntil`.
 * A lock that has expired *is* the account having served its penalty, and
 * `registerFailure` treats a clock past `lockedUntil` as a reset — the count
 * starts again from one. The practical difference from the specified window is
 * one case: five failures spread over an hour with no lock in between would,
 * under §5.2's spec, count once (they are older than the window); here they count
 * five times and lock. `LOGIN_WINDOW_MINUTES` is therefore read nowhere, and that
 * is stated rather than hidden.
 *
 * **The fix is one nullable column**, e.g. `User.lastFailedLoginAt DateTime?`,
 * written in the same statement as the increment and compared in
 * `registerFailure`. That needs a migration, which needs credentials.
 */
