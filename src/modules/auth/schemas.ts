/**
 * Auth request/response schemas.
 *
 * Two rules apply to every schema in this file:
 *
 *   1. **`.strict()` on bodies.** A silently discarded field on a login or a password
 *      change is a support ticket with no trace — the caller believes they sent it.
 *   2. **Nothing here names a database column.** These are the wire contract; the
 *      repository maps them to Prisma. Keeping the two apart is what lets a column be
 *      renamed without breaking a client, and a client field renamed without a
 *      migration.
 *
 * ## Where the contract comes from
 *
 * `guide.md` is truncated at §5.9, so §9.1 (identity and RBAC) — which owns the auth
 * endpoints — is absent from the file. These shapes are therefore inferred from what
 * the rest of the codebase already assumes:
 *
 *   - `authenticate.ts` defines the credential *locations*: an `Authorization: Bearer`
 *     header, and an `ACCESS_COOKIE_NAME` cookie as the SPA fallback. Login has to be
 *     able to mint both.
 *   - `tokens.ts` defines the access-token claims (`sub`/`fac`/`sid`/`rol`/`pv`) and
 *     the opaque, single-use refresh token.
 *   - `Session` (schema) defines idle and absolute expiry and `rotatedFromId`.
 *   - §5.2 fixes the TTL keys, and §5.8's readiness contract implies a liveness probe
 *     that never authenticates.
 *
 * **This should be reconciled against §9.1 when the guide is complete.** Until then it
 * is recorded as an open question in BUILD_STATUS.md rather than presented as settled.
 */
import { z } from "zod";

import { PAGINATION } from "../../config/constants.js";

/* ------------------------------------------------------------------- login */

/**
 * `POST /auth/login`.
 *
 * `facility` is optional because most deployments run one hospital. Where a staff
 * member has memberships at several, omitting it selects the `UserFacility.isDefault`
 * row, and a request naming one the user does not belong to fails with the same
 * generic 401 as a wrong password — a distinguishable error would confirm which
 * facilities exist to someone probing staff accounts.
 */
export const loginSchema = z
  .object({
    email: z.string().min(3).max(320),
    password: z.string().min(1).max(1024),
    facility: z.uuid().optional(),
    /**
     * Set by the client so the audit trail records which of the user's accounts was
     * used. Purely informational; never trusted for authorisation.
     */
    deviceLabel: z.string().max(120).optional(),
    /**
     * The login form's "Keep me signed in on this device".
     *
     * It controls **cookie persistence only** — a `Max-Age` on the refresh cookie
     * versus a browser-session cookie that dies with the browser. It deliberately
     * does *not* extend `absoluteExpiresAt`, because no environment key encodes a
     * longer remembered window: §5.2 has `SESSION_IDLE_TTL_HOURS`,
     * `SESSION_ABSOLUTE_TTL_HOURS`, `REFRESH_TOKEN_TTL_DAYS` and
     * `REFRESH_TOKEN_ABSOLUTE_TTL_DAYS` and none of them is "how long a user who
     * ticks the box stays signed in". Inventing a fifth TTL here would be a
     * configuration the operator cannot see and cannot change.
     *
     * Defaults to `true`, so a client that sends nothing behaves like a browser
     * being asked the question and answering yes.
     */
    remember: z.boolean().default(true),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;

/* ----------------------------------------------------------------- refresh */

/** `POST /auth/refresh` — the refresh token arrives in the cookie, not the body. */
/**
 * Refresh presents its token in a cookie, never in the body, so the body is
 * empty by contract. It is `optional` too: the route deliberately does not sit
 * behind `requireJsonBody` — see the CSRF note in `auth.router.ts` — because an
 * empty JSON body cannot pass an empty-body guard, and refresh needs no body at
 * all to be a well-formed request.
 */
export const refreshSchema = z.object({}).strict().optional();

/* -------------------------------------------------------- switch facility */

export const switchFacilitySchema = z
  .object({
    facilityId: z.uuid(),
  })
  .strict();

export type SwitchFacilityInput = z.infer<typeof switchFacilitySchema>;

/* --------------------------------------------------------- change password */

/**
 * `POST /auth/change-password`.
 *
 * `currentPassword` is required even though the caller already holds a valid access
 * token: the token proves who signed in, not that the person at the keyboard is still
 * that person. A shared workstation left unlocked is exactly the case this catches.
 *
 * `revokeOtherSessions` defaults to `true`. A password change is the standard response
 * to "I think someone else got in", and it is useless if the attacker's session
 * survives it.
 */
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(1).max(1024),
    revokeOtherSessions: z.boolean().default(true),
  })
  .strict();

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/* -------------------------------------------------------------- responses */

/** The profile `GET /auth/me` returns. Never includes `passwordHash` or MFA secrets. */
export interface SessionUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string;
  title: string | null;
  speciality: string | null;
  status: string;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
}

export interface FacilityMembership {
  facilityId: string;
  facilityName: string;
  facilitySlug: string;
  isDefault: boolean;
}

export interface SessionProfile {
  user: SessionUser;
  facility: { id: string; name: string; slug: string; timezone: string; currency: string };
  roles: string[];
  permissions: string[];
  memberships: FacilityMembership[];
  session: { id: string; issuedAt: string; expiresAt: string; absoluteExpiresAt: string };
}

/** What `POST /auth/login` and `POST /auth/refresh` return in `data`. */
export interface IssuedSession {
  accessToken: string;
  /** Seconds until the access token expires, so the client need not parse the JWT. */
  expiresIn: number;
  tokenType: "Bearer";
  /** The refresh token, for clients that store it rather than rely on the cookie. */
  refreshToken: string;
  mustChangePassword: boolean;
  mfaRequired: boolean;
  profile: SessionProfile;
}

/** What `POST /auth/change-password` returns in `data`. */
export interface PasswordChangeResult {
  changedAt: string;
  /**
   * How many other sessions were ended.
   *
   * Returned rather than hidden because it is the only way the caller can tell
   * "you signed out of your tablet and your phone" from "you signed out of nothing",
   * and because a user who cannot see that should ask why their phone stopped
   * working.
   */
  revokedSessions: number;
}

/* ------------------------------------------------------- query: my sessions */
/**
 * `GET /auth/sessions` — the caller's own sessions, so a user can see where they are
 * signed in and revoke the ones they do not recognise.
 *
 * Keyset pagination, per ADR-006: this list is append-heavy and a session table that
 * grows past a few thousand rows makes offset pagination both slow and unstable under
 * concurrent sign-ins.
 */
export const mySessionsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(PAGINATION.MAX_PAGE_SIZE).default(PAGINATION.DEFAULT_PAGE_SIZE),
    cursor: z.string().optional(),
  })
  .strip();

export type MySessionsQuery = z.infer<typeof mySessionsQuerySchema>;

export interface SessionSummary {
  id: string;
  current: boolean;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}
