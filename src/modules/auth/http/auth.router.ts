/**
 * `POST /auth/*` — the HTTP contract for the auth module.
 *
 * ## Where the contract comes from
 *
 * `guide.md` is truncated at §5.9, so §9.1 (identity and RBAC) — which owns these
 * endpoints — is absent from the file. What is here is inferred from the rest of
 * the codebase, which already defines every fixed point:
 *
 *   - `authenticate.ts` defines `ACCESS_COOKIE_NAME` and the Bearer/cookie
 *     credential locations, so login must mint both; `REFRESH_COOKIE_NAME` is
 *     defined alongside it by this module's mount (`authenticate.ts`).
 *   - `auth.service.ts` pins the response shapes (`IssuedSession`,
 *     `SessionProfile`, `PasswordChangeResult`) and every 401 reason string.
 *   - `auth.schemas.ts` pins the request bodies.
 *
 * The inference is recorded as an open question in BUILD_STATUS.md, to be
 * reconciled against §9.1 when the guide is complete.
 *
 * ## Why this module is mounted in the PUBLIC group with per-route `authenticate`
 *
 * Login and refresh cannot sit behind `authenticate` — a refresh request presents a
 * refresh token, not an access token, by definition. So the module router mounts in
 * the public group and applies `authenticate` per route: `/me`, `/logout`,
 * `/change-password`, `/sessions` and `/switch-facility` all require it, and only
 * `login`/`refresh` are truly anonymous.
 *
 * ## CSRF
 *
 * `login`/`refresh` set `httpOnly` cookies, which a same-origin SPA reads by
 * sending them back on subsequent requests. That is the classic cookie-attack
 * surface, and it is closed here the same way a JSON API is closed without a token:
 *
 *  1. `SameSite=Lax` (the default in `env`) — a cross-site form POST cannot attach
 *     the cookie at all.
 *  2. These routes demand `Content-Type: application/json` via `requireJsonBody`
 *     and a parsed JSON body via `validate`. A cross-origin `fetch` carrying that
 *     content type triggers a CORS preflight, and the preflight is rejected for any
 *     origin outside `CORS_ORIGINS`; a cross-origin *form* cannot send
 *     `application/json` without JavaScript, which cannot bypass the preflight.
 *
 * `POST /refresh` is the one exception: its body is empty by contract (the token
 * is in the cookie), so `requireJsonBody` would reject every well-formed request.
 * It keeps `validate` plus the empty strict schema, and relies on SameSite +
 * preflight — the refresh token lives in an `httpOnly` cookie that a cross-site
 * request cannot attach under `SameSite=Lax`.
 *
 * `env.CSRF_HEADER_NAME` is therefore advertised in the CORS allow-list but no token
 * is issued or checked. Stated here because an operator reading the env file could
 * reasonably assume it is load-bearing.
 */
import { Router, type CookieOptions, type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../../../config/env.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  authenticate,
  invalidateActorCache,
} from "../../../http/middleware/authenticate.js";
import { normaliseIp } from "../../../http/middleware/audit.js";
import { requireJsonBody } from "../../../http/middleware/not-found.js";
import { authRateLimit } from "../../../http/middleware/rate-limit.js";
import { currentContext } from "../../../http/middleware/request-context.js";
import { validate } from "../../../http/middleware/validate.js";
import { noContent, ok, sendPaginated } from "../../../http/response.js";
import { requireActor } from "../../../platform/db/request-context.js";
import { UnauthorizedError } from "../../../platform/errors/index.js";
import {
  changePasswordSchema,
  loginSchema,
  mySessionsQuerySchema,
  refreshSchema,
  switchFacilitySchema,
  type IssuedSession,
} from "../schemas.js";
import {
  changePassword,
  contextFromRequest,
  listMySessions,
  login,
  logout,
  me,
  refresh,
  revokeSessionById,
  switchFacility,
  type AuthRequestContext,
} from "../service.js";

/** `DELETE /auth/sessions/:id` — the id is a UUID and nothing else. */
const sessionIdParam = z.object({ id: z.uuid() }).strict();

export function authRouter(): Router {
  const router = Router();

/* -------------------------------------------------------------------- login */

router.post(
  "/login",
  authRateLimit,
  requireJsonBody,
  validate({ body: loginSchema }),
  async (req, res) => {
    const input = loginSchema.parse(req.body);
    const { session } = await login(input, requestFacts(req));
    setSessionCookies(res, session, input.remember);
    ok(res, session);
  },
);

/* ------------------------------------------------------------------ refresh */

router.post(
  "/refresh",
  authRateLimit,
  // No `requireJsonBody` on refresh: its body is empty by contract (see
  // `refreshSchema`), and an empty JSON object cannot pass the empty-body guard.
  validate({ body: refreshSchema }),
  async (req, res) => {
    const { session } = await refresh(refreshTokenFrom(req), requestFacts(req));
    // `remember` semantics are preserved by the existing cookie's presence: if the
    // browser session survived to reach this endpoint, it survives the rotation.
    setSessionCookies(res, session, true);
    ok(res, session);
  },
);

/* --------------------------------------------------------------------- me */

router.get("/me", authenticate, async (_req, res) => {
  ok(res, await me(requireActor()));
});

/* ------------------------------------------------------------------- logout */

router.post("/logout", authenticate, async (req, res) => {
  const actor = requireActor();
  await logout(actor, requestFacts(req));
  invalidateActorCache(actor.sessionId);
  clearSessionCookies(res);
  noContent(res);
});

/* --------------------------------------------------------- change password */

router.post(
  "/change-password",
  authenticate,
  requireJsonBody,
  validate({ body: changePasswordSchema }),
  async (req, res) => {
    const result = await changePassword(requireActor(), changePasswordSchema.parse(req.body), requestFacts(req));
    invalidateActorCache();
    ok(res, result);
  },
);

/* -------------------------------------------------------------- sessions */

router.get("/sessions", authenticate, validate({ query: mySessionsQuerySchema }), async (req, res) => {
  sendPaginated(res, await listMySessions(requireActor(), mySessionsQuerySchema.parse(req.query)));
});

router.delete("/sessions/:id", authenticate, validate({ params: sessionIdParam }), async (req, res) => {
  const { id } = sessionIdParam.parse(req.params);
  await revokeSessionById(requireActor(), id, requestFacts(req));
  invalidateActorCache(id);
  noContent(res);
});

/* --------------------------------------------------------- switch facility */

router.post(
  "/switch-facility",
  authenticate,
  requireJsonBody,
  validate({ body: switchFacilitySchema }),
  async (req, res) => {
    const actor = requireActor();
    const { session, facilityId } = await switchFacility(
      actor,
      switchFacilitySchema.parse(req.body).facilityId,
      requestFacts(req),
    );
    invalidateActorCache(actor.sessionId);
    // The incoming refresh cookie has no detectable `Max-Age` server-side, so a
    // switch cannot tell "user asked to be remembered" from "session cookie". It
    // keeps the user signed in to the ceiling rather than dropping them at the
    // next browser close — the conservative direction for a deliberate action.
    setSessionCookies(res, session, true);
    ok(res, session, { facilityId });
  },
);

return router;
}

/* ---------------------------------------------------------------- cookies */

function cookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: env.COOKIE_PATH,
    ...(env.COOKIE_DOMAIN === undefined ? {} : { domain: env.COOKIE_DOMAIN }),
  };
}

/**
 * Writes both cookies for a freshly-minted session.
 *
 * `remember` controls refresh-cookie **persistence only**. True → the cookie's
 * `Max-Age` is exactly the session's remaining `absoluteExpiresAt`, so it can never
 * outlive the ceiling the server enforces. False → no `Max-Age`, which is the
 * browser's "session cookie" — it dies with the browser, and the access cookie
 * (five minutes of `maxAge`) does not survive either.
 */
function setSessionCookies(res: Response, session: IssuedSession, remember: boolean): void {
  res.cookie(ACCESS_COOKIE_NAME, session.accessToken, {
    ...cookieOptions(),
    maxAge: session.expiresIn * 1000,
  });

  const remainingMs = Math.max(0, Date.parse(session.profile.session.absoluteExpiresAt) - Date.now());
  res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, {
    ...cookieOptions(),
    ...(remember ? { maxAge: remainingMs } : {}),
  });
}

function clearSessionCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE_NAME, cookieOptions());
  res.clearCookie(REFRESH_COOKIE_NAME, cookieOptions());
}

/* --------------------------------------------------------------- helpers */

/** The request facts the service needs, read exactly where the middleware stored them. */
function requestFacts(req: Request): AuthRequestContext {
  return contextFromRequest({
    requestId: currentContext()?.requestId ?? "n/a",
    ip: req.ip === undefined ? undefined : normaliseIp(req.ip),
    userAgent: req.get("user-agent"),
  });
}

/** The refresh token arrives in its cookie, never in the body. */
function refreshTokenFrom(req: Request): string {
  const cookies: Record<string, unknown> | undefined = (req as Request & { cookies?: Record<string, unknown> })
    .cookies;
  const value = cookies?.[REFRESH_COOKIE_NAME];
  if (typeof value === "string" && value.length > 0) return value;
  throw new UnauthorizedError("A refresh token is required.", {
    details: { reason: "no_refresh_token" },
  });
}