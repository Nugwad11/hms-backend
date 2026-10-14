/**
 * Security headers, CORS, and body parsing.
 *
 * Grouped in one module because these are the settings an operator tunes
 * together and the interactions between them are the bug-prone part: CSP breaks
 * Swagger UI, `COOKIE_SAMESITE=none` breaks the auth cookie on a cross-site
 * frontend, and a `no-store` default is silently undone by a permissive CORS
 * policy.
 *
 * ## The shape of every export in this module
 *
 * **An exported `RequestHandler` is the handler, never a factory that builds one.**
 *
 * The distinction is load-bearing and TypeScript cannot enforce it. A zero-parameter
 * function returning a `RequestHandler` is perfectly assignable to `RequestHandler`
 * (fewer parameters is fine, and a non-`void` return is fine where `void` is
 * expected), so `app.use(hostGuard)` compiles, lints, typechecks — and then hangs
 * every request in the process, because Express calls the factory, throws away the
 * handler it returns, and waits forever for a `next()` that is inside the closure
 * nobody captured.
 *
 * That is not hypothetical: it is how `app.use(attachOutcome)` shipped, and it is
 * invisible to unit tests because the middleware under test is the one that works.
 * It is caught only by a test that drives the assembled app — `src/app.test.ts`,
 * where `GET /healthz` hanging is the whole failure signal.
 *
 * So: middleware with configuration stays a factory (`tagMount(prefix)`,
 * `createRateLimit(options)` — a required parameter makes the omission a type
 * error). Middleware without configuration is a `const`. Every middleware in
 * `src/http/middleware/` follows this, and `app.ts` mounts them without parentheses.
 */
import cookieParser from "cookie-parser";
import cors from "cors";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import helmet from "helmet";

import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { ForbiddenError } from "../../platform/errors/index.js";

/* ------------------------------------------------------------------- CORS */

/**
 * Origin allow-list.
 *
 * An allow-list, never `origin: true` with credentials. Reflecting an arbitrary
 * origin while sending `Access-Control-Allow-Credentials: true` is the standard
 * way a cross-origin API becomes readable by any website a clinician visits.
 */
function corsOrigin(origin: string | undefined): boolean | string {
  // Same-origin requests, `curl`, and server-to-server calls send no Origin.
  // They are not a cross-origin request, so there is nothing to allow.
  if (origin === undefined) return false;
  return env.CORS_ORIGINS.includes(origin);
}

function corsOptionsDelegate(): Parameters<typeof cors>[0] {
  return {
    origin: corsOrigin,
    credentials: env.CORS_CREDENTIALS,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id", "X-Facility-Id", env.CSRF_HEADER_NAME],
    exposedHeaders: ["X-Request-Id", "RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset", "ETag"],
    maxAge: 600,
    optionsSuccessStatus: 204,
  };
}

export const corsMiddleware: RequestHandler = cors({
  ...corsOptionsDelegate(),
  /**
   * Dynamic origin check.
   *
   * Rejecting with an `Error` is what makes the `cors` package skip the
   * `Access-Control-Allow-*` headers entirely, so the browser blocks the
   * response. Returning `false` without an error would still emit the headers
   * with a wildcard, which grants the request and then leaves the client to
   * discover the problem.
   *
   * The rejection is logged because a misconfigured `CORS_ORIGINS` is otherwise
   * discovered by a user reporting a blank dashboard, with nothing server-side
   * to explain it.
   */
  origin(origin, callback) {
    if (origin === undefined) {
      // Same-origin, curl, and server-to-server requests send no Origin. There
      // is no cross-origin request to allow or refuse.
      callback(null, true);
      return;
    }
    if (corsOrigin(origin) === true) {
      callback(null, true);
      return;
    }
    logger.warn({ origin }, "CORS origin rejected");
    callback(new ForbiddenError("This origin is not permitted.", { reportable: false }), false);
  },
});

/* --------------------------------------------------------------- CSP / HSTS */

/**
 * Content-Security-Policy.
 *
 * `connect-src` includes the configured frontend origin explicitly because the API
 * and the app are on different ports in development, and `'self'` alone would
 * block the browser's fetch. Swagger UI needs `unsafe-inline` for its bundled
 * stylesheet; it is only reachable when `ENABLE_SWAGGER_UI` is on, and it is served
 * on a separate path with a stricter policy applied in `router.ts`.
 */
function contentSecurityPolicy(): string[] {
  const directives = [
    "default-src 'self'",
    `connect-src 'self' ${env.FRONTEND_URL}`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Prevents a compromised dependency from rewriting a script tag on a page
    // that renders a stored value. `script-src` keeps 'unsafe-inline' for Swagger
    // only; see `swaggerCsp` in router.ts for the stricter docs policy.
    "frame-ancestors 'none'",
  ];
  if (env.CSP_ENABLED) directives.push("script-src 'self' 'unsafe-inline'");
  return directives;
}

/**
 * `Record<string, unknown>` rather than a `string[]`: helmet's directive type is a
 * keyed record of source lists, and an array of strings is not assignable to it.
 *
 * Hoisted out of `helmetMiddleware` so the CSP is parsed once, at import, rather
 * than on every `createApp()`.
 */
const HELMET_DIRECTIVES = Object.fromEntries(
  contentSecurityPolicy().map((directive) => {
    const space = directive.indexOf(" ");
    return space === -1
      ? [directive, []]
      : [directive.slice(0, space), directive.slice(space + 1).split(/\s+/)];
  }),
) as Record<string, string[]>;

export const helmetMiddleware: RequestHandler = helmet({
  contentSecurityPolicy: env.CSP_ENABLED ? { directives: HELMET_DIRECTIVES, useDefaults: false } : false,
  // The API serves JSON; a strict transport policy on an API origin adds nothing
  // and breaks local HTTP development. HSTS belongs on the frontend's origin.
  hsts: env.HSTS_ENABLED ? { maxAge: 31_536_000, includeSubDomains: true, preload: true } : false,
  // This is an API, not a document host: no referrer to leak, and a strict
  // policy here would strip the origin header CORS needs.
  referrerPolicy: { policy: "no-referrer" },
  crossOriginResourcePolicy: { policy: "same-site" },
  // Uploaded files are served from a different path; a strict COEP would block
  // them, so it is disabled rather than half-configured.
  crossOriginEmbedderPolicy: false,
});

/* ------------------------------------------------------------- body parsing */

/**
 * A request carrying the exact bytes the JSON parser read.
 *
 * Payment-gateway webhooks sign the raw body, so it is captured once here rather
 * than re-derived per route. `rawBodyOf` is the only supported way to read it.
 */
export interface RequestWithRawBody extends Request {
  rawBody?: Buffer;
}

/** The raw request bytes, when the body was JSON and the parser ran. */
export function rawBodyOf(req: Request): Buffer | undefined {
  return (req as RequestWithRawBody).rawBody;
}

/**
 * JSON and form body parsing.
 *
 * `BODY_LIMIT` is a hard ceiling on the request body. The file-upload limit
 * (`UPLOAD_MAX_BYTES`) is separate and much larger: attachments go through a
 * streaming route that enforces its own budget, so raising the JSON limit to
 * accommodate a 25 MB attachment would leave every other endpoint exposed to a
 * 25 MB request too.
 */
export function bodyParsers(): RequestHandler[] {
  const json = express.json({
    limit: env.BODY_LIMIT,
    // Reject a non-JSON content type on a route that expects JSON rather than
    // silently handing the handler `{}`, which surfaces as "field is required" for
    // a field the caller believes they sent.
    type: ["application/json", "application/*+json"],
    // Stash the exact bytes on the request. Payment-gateway webhooks sign the raw
    // body; re-serialising the parsed object would reorder keys and invalidate a
    // correct signature. Reading the buffer is cheap and harmless elsewhere.
    verify: (req, _res, buf) => {
      (req as RequestWithRawBody).rawBody = Buffer.from(buf);
    },
  });
  // `extended: false` means the querystring parser is used, which has no nesting
  // concept at all. Accepting `a[b][c][d]…` deeply nested keys is a denial-of-service
  // surface, not a feature: nothing in this API posts a form body, and the one
  // form-shaped request it does accept (a webhook) is a flat key/value payload.
  const urlencoded = express.urlencoded({ limit: env.BODY_LIMIT, extended: false });
  return [json, urlencoded];
}

export const cookieMiddleware: RequestHandler = cookieParser();

/* ------------------------------------------------------------- proxy trust */

/**
 * `TRUST_PROXY` is the number of proxy hops in front of this process, not a
 * boolean. Setting it to `true` unconditionally would let any client forge
 * `X-Forwarded-For` and defeat every IP-keyed rate limit and audit-logged IP
 * address. Setting it to `false` behind a real proxy makes every request appear to
 * come from the proxy, which collapses the limits to one bucket for the whole
 * hospital. The count has to be right.
 */
export function trustProxy(app: Express): void {
  app.set("trust proxy", env.TRUST_PROXY);
  if (env.TRUST_PROXY > 0) {
    logger.info(
      { trustProxy: env.TRUST_PROXY },
      "trusting X-Forwarded-* from the configured number of proxy hops",
    );
  }
}

/* --------------------------------------------------------------- misc */

/**
 * Rejects a request whose `Host` is not one this deployment answers for.
 *
 * Cheap protection against DNS-rebinding a browser-based attacker at a developer's
 * machine, and against a misconfigured proxy forwarding for a decommissioned
 * hostname. An empty `Host` (HTTP/1.0) is allowed — some internal health checkers
 * omit it.
 */
export const hostGuard: RequestHandler = function host(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const host = req.get("host");
  if (host === undefined) {
    next();
    return;
  }
  const hostname = host.replace(/:\d+$/, "").toLowerCase();
  const permitted = [
    new URL(env.APP_URL).hostname,
    new URL(env.FRONTEND_URL).hostname,
    "localhost",
    "127.0.0.1",
  ];
  if (!permitted.includes(hostname)) {
    next(
      new ForbiddenError("This host is not served by this deployment.", {
        details: { host: "unrecognised Host header" },
      }),
    );
    return;
  }
  next();
};
