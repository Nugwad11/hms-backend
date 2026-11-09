/**
 * Onboard — router.
 *
 * Anonymous onboarding endpoints to inspect initialization status
 * and configure the first hospital tenant & admin account.
 */
import { Router, type Request, type Response } from "express";
import { env } from "../../config/env.js";
import { normaliseIp } from "../../http/middleware/audit.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { authRateLimit } from "../../http/middleware/rate-limit.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { validate } from "../../http/middleware/validate.js";
import { ok } from "../../http/response.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from "../../http/middleware/authenticate.js";
import type { IssuedSession } from "../auth/schemas.js";
import type { AuthRequestContext } from "../auth/service.js";
import { onboardSchema } from "./schemas.js";
import { getOnboardStatus, setupHospital } from "./service.js";

function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: "/",
    domain: env.COOKIE_DOMAIN,
  } as const;
}

function setSessionCookies(res: Response, session: IssuedSession): void {
  res.cookie(ACCESS_COOKIE_NAME, session.accessToken, {
    ...cookieOptions(),
    maxAge: session.expiresIn * 1000,
  });

  const remainingMs = Math.max(0, Date.parse(session.profile.session.absoluteExpiresAt) - Date.now());
  res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, {
    ...cookieOptions(),
    maxAge: remainingMs,
  });
}

function requestFacts(req: Request): AuthRequestContext {
  return {
    requestId: currentContext()?.requestId ?? "n/a",
    ipAddress: req.ip === undefined ? null : normaliseIp(req.ip),
    userAgent: req.get("user-agent") ?? null,
  };
}

export function onboardRouter(): Router {
  const router = Router();

  // GET /api/v1/onboard/status
  router.get("/status", async (_req, res) => {
    const status = await getOnboardStatus();
    ok(res, status);
  });

  // POST /api/v1/onboard
  router.post(
    "/",
    authRateLimit,
    requireJsonBody,
    validate({ body: onboardSchema }),
    async (req, res, next) => {
      try {
        const input = onboardSchema.parse(req.body);
        const { session } = await setupHospital(input, requestFacts(req));
        setSessionCookies(res, session);
        ok(res, session);
      } catch (err) {
        console.error("Onboarding failed:", err);
        next(err);
      }
    },
  );

  return router;
}
