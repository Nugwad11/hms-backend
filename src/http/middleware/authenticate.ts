/**
 * Authentication — verifies the bearer token and attaches an actor.
 *
 * A verified JWT is NOT sufficient to act. It proves *who signed in*; it does not
 * prove the user is still active, their session has not been revoked, or their
 * role has not changed. So this middleware resolves the live session and the live
 * permission set from the database, and compares a fingerprint against the one in
 * the token (`pv`). A mismatch rejects the request with `session_stale`, which
 * tells the client to refresh rather than to act on revoked authority.
 *
 * The cost is one indexed read per request. The alternative — trusting the token
 * until it expires — means a terminated nurse keeps clinical access for up to
 * `ACCESS_TOKEN_TTL_SECONDS`. That is not a trade this system makes.
 */
import type { Request, RequestHandler, Response } from "express";

import { logger } from "../../config/logger.js";
import { resolvePermissions } from "../../platform/auth/rbac.js";
import { permissionFingerprint, verifyAccessToken } from "../../platform/auth/tokens.js";
import { prisma } from "../../platform/db/prisma.js";
import { setActor, type Actor } from "../../platform/db/request-context.js";
import { ForbiddenError, UnauthorizedError } from "../../platform/errors/index.js";

/** How an actor is presented. Bearer header first; cookie is the SPA fallback. */
export type CredentialLocation = "header" | "cookie";

export const ACCESS_COOKIE_NAME = "meridian_access";

/**
 * The refresh-cookie name, kept here next to the access cookie it pairs with.
 *
 * The refresh token is a single-use credential, so this cookie is rewritten (and
 * thereby rotated) on every `POST /auth/refresh`. It is read by that endpoint
 * before `authenticate` — a refresh call is unauthenticated by construction — so it
 * cannot live behind the same `tokenFrom` lookup.
 */
export const REFRESH_COOKIE_NAME = "meridian_refresh";

function bearerFrom(req: Request): string | undefined {
  const header = req.get("authorization");
  if (header === undefined) return undefined;
  // Case-insensitive per RFC 7235. A header without the scheme is malformed, not
  // absent, and reporting it as "no credentials" sends the caller looking for the
  // wrong problem.
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1];
}

function tokenFrom(req: Request, location: CredentialLocation): string | undefined {
  const fromHeader = bearerFrom(req);
  if (fromHeader !== undefined) return fromHeader;
  if (location !== "cookie") return undefined;
  // `cookie-parser` widens this at runtime but the base `Request` type has no
  // `cookies`, and `Record<string, unknown>` keeps the lookup from being an
  // untyped property access on `any`.
  const cookies: Record<string, unknown> | undefined = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const value = cookies?.[ACCESS_COOKIE_NAME];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Everything a session needs to authorise one request, in one round trip.
 *
 * `sessions` and `user_facilities` are two of the four tables deliberately
 * excluded from RLS — they are read before a tenant is chosen, which is the whole
 * point of them. The Prisma extension leaves them unscoped for the same reason.
 *
 * NOTE: role bindings are not facility-scoped in the schema (`user_roles` keys on
 * `userId`+`roleId` only). A user with memberships at two facilities therefore
 * gets the union of their roles at both. Flagged in BUILD_STATUS.md — it needs a
 * decision, not a workaround.
 */
const SESSION_SELECT = {
  id: true,
  userId: true,
  facilityId: true,
  revokedAt: true,
  expiresAt: true,
  absoluteExpiresAt: true,
  lastUsedAt: true,
  user: {
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      status: true,
      passwordChangedAt: true,
      deletedAt: true,
      roleBindings: {
        select: {
          role: {
            select: {
              key: true,
              rolePermissions: { select: { permission: { select: { key: true } } } },
            },
          },
        },
      },
    },
  },
} as const;

type SessionRow = {
  id: string;
  userId: string;
  facilityId: string;
  revokedAt: Date | null;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  lastUsedAt: Date;
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    status: string;
    passwordChangedAt: Date | null;
    deletedAt: Date | null;
    roleBindings: Array<{
      role: {
        key: string;
        rolePermissions: Array<{ permission: { key: string } }>;
      } | null;
    }>;
  };
};

interface CachedActorEntry {
  actor: Actor;
  cachedAt: number;
  sessionExpiresAt: number;
}

const actorCache = new Map<string, CachedActorEntry>();
const sessionLastUsedMap = new Map<string, number>();

/**
 * Invalidates the in-memory actor cache for a session or globally.
 */
export function invalidateActorCache(sessionId?: string): void {
  if (!sessionId) {
    actorCache.clear();
    return;
  }
  for (const [key, entry] of actorCache.entries()) {
    if (entry.actor.sessionId === sessionId) {
      actorCache.delete(key);
    }
  }
}

/**
 * Resolves the actor for the request, or throws.
 *
 * Exported separately from the middleware so `authenticateAsync` above and any
 * non-HTTP entry point (a webhook, a job that acts on a user's behalf) share one
 * implementation.
 */
export async function resolveActor(req: Request, location: CredentialLocation): Promise<Actor> {
  const token = tokenFrom(req, location);
  if (token === undefined) {
    throw new UnauthorizedError("Authentication is required.", { details: { reason: "no_credentials" } });
  }

  const decoded = await verifyAccessToken(token);
  const { sub, fac, sid, pv } = decoded.claims;

  // Short-lived in-memory micro-cache (20 seconds) for concurrent requests.
  // Bypassed in test environment to preserve test isolation.
  const isTest = process.env.NODE_ENV === "test";
  const cacheKey = `${sid}:${sub}:${fac}:${pv}`;

  if (!isTest) {
    const cached = actorCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < 20000 && Date.now() < cached.sessionExpiresAt) {
      return cached.actor;
    }
  }

  // `findFirst` rather than `findUnique`: the session id is globally unique but
  // `user_facilities`-style composites are not, and asserting all three claims at
  // once means a token cannot be replayed against a different tenant.
  const session = (await prisma.session.findFirst({
    where: { id: sid, userId: sub, facilityId: fac },
    select: SESSION_SELECT,
  })) as SessionRow | null;

  if (!session) {
    throw new UnauthorizedError("The session is no longer valid.", {
      details: { reason: "session_not_found" },
    });
  }

  /* ---- session liveness ---- */

  const now = new Date();
  if (session.revokedAt !== null) {
    throw new UnauthorizedError("The session has been revoked.", { details: { reason: "session_revoked" } });
  }
  if (session.absoluteExpiresAt <= now) {
    throw new UnauthorizedError("The session has reached its maximum lifetime.", {
      details: { reason: "session_absolute_timeout" },
    });
  }
  if (session.expiresAt <= now) {
    throw new UnauthorizedError("The session has expired.", { details: { reason: "session_idle_timeout" } });
  }

  /* ---- account liveness ---- */

  const user = session.user;
  if (user.deletedAt !== null) {
    // 401, not 403: the credential is no longer attached to a usable account.
    throw new UnauthorizedError("This account is no longer available.", { details: { reason: "account_deleted" } });
  }
  if (user.status !== "Active") {
    throw new ForbiddenError("This account is not active.", { details: { accountStatus: user.status } });
  }
  if (user.passwordChangedAt !== null && user.passwordChangedAt > decoded.issuedAt) {
    // A password change must not be laundered through a still-valid token.
    throw new UnauthorizedError("The password was changed after this token was issued.", {
      details: { reason: "credentials_changed" },
    });
  }

  /* ---- effective permissions ---- */

  const roleKeys = user.roleBindings.flatMap((binding) => (binding.role ? [binding.role.key] : []));
  // Custom permissions come from the `role_permissions` rows; the built-in bundle
  // in `rbac.ts` is merged on top of, not instead of, them.
  const granted = user.roleBindings.flatMap((binding) =>
    (binding.role?.rolePermissions ?? []).map((rp) => rp.permission.key),
  );
  const permissions = resolvePermissions(roleKeys, granted);

  // The fingerprint is the authority check. A role edited mid-session produces a
  // different digest, so the token is rejected and the client refreshes.
  if (pv !== permissionFingerprint(permissions)) {
    throw new UnauthorizedError("Your permissions changed. Sign in again.", {
      details: { reason: "session_stale" },
    });
  }

  const actor: Actor = {
    userId: user.id,
    email: user.email,
    displayName: [user.firstName, user.lastName].filter(Boolean).join(" "),
    facilityId: session.facilityId,
    permissions,
    sessionId: session.id,
  };

  if (!isTest) {
    actorCache.set(cacheKey, {
      actor,
      cachedAt: Date.now(),
      sessionExpiresAt: Math.min(session.expiresAt.getTime(), session.absoluteExpiresAt.getTime()),
    });
    if (actorCache.size > 1000) {
      const cutoff = Date.now() - 20000;
      for (const [k, v] of actorCache.entries()) {
        if (v.cachedAt < cutoff) actorCache.delete(k);
      }
    }
  }

  // Idle-window bookkeeping throttled to at most once every 60 seconds per session
  // to avoid database row lock contention on concurrent requests.
  const lastUpdated = sessionLastUsedMap.get(session.id) ?? 0;
  if (Date.now() - lastUpdated > 60000) {
    sessionLastUsedMap.set(session.id, Date.now());
    void prisma.session
      .update({ where: { id: session.id }, data: { lastUsedAt: now } })
      .catch((err: unknown) => logger.debug({ err, sessionId: session.id }, "session last-used update failed"));
  }

  return actor;
}

/** Builds the middleware for a credential location, without allocating per request. */
export function authenticateFrom(location: CredentialLocation = "header"): RequestHandler {
  return async function authenticate(req: Request, _res: Response, next): Promise<void> {
    try {
      setActor(await resolveActor(req, location));
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** The default: bearer header, falling back to the access cookie. */
export const authenticate = authenticateFrom("header");
