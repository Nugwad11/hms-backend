/**
 * Rate limiting.
 *
 * Four tiers rather than one, because a single limit is always wrong for some
 * caller. A shared 300/min is fine for browsing and useless for a ward round where
 * forty nurses each refresh a list every ten seconds; a shared 10/min is right for
 * login and absurd for reading a patient chart.
 *
 * | Tier | Applies to | Why separate |
 * |---|---|---|
 * | global  | every request | backstop against a runaway client |
 * | auth    | `/auth/*` | credential stuffing, which is attempts per source |
 * | write   | POST/PUT/PATCH/DELETE | expensive operations, bulk payloads |
 * | search  | `?q=`, `/search`, patient-ID lookup | the vector for enumerating records |
 *
 * ## Keying
 *
 * Authenticated requests are keyed by **actor**, not IP. Behind a hospital NAT or
 * a single egress proxy every request shares one address, so an IP-keyed limit
 * either does nothing (the limit is huge) or locks out the whole hospital (the
 * limit is small). Keying by user also makes the limit meaningful: it bounds what
 * one account can do, which is the thing being protected.
 *
 * Unauthenticated requests are keyed by IP, which is the only identity available.
 * That is not a special case for the login tier — it is every unauthenticated
 * request, and `/auth/*` is unauthenticated by definition.
 *
 * ## What every tier inherits
 *
 * `createRateLimit` applies the same guarantees to every limiter it builds: draft-7
 * headers with no legacy `X-RateLimit-*` set, the actor/IP key, a `problem+json`
 * 429, and no charge for a request that failed with a 5xx. A tier supplies only its
 * window, its budget, and optionally a `skip`. Anything else — a second header
 * convention, a string body, a default key — is a tier that has quietly stopped
 * being part of this API.
 *
 * ## Storage
 *
 * In-process, deliberately. `express-rate-limit` with a memory store is correct for
 * a single Node process behind a proxy, which is the deployment §3.1 targets. A
 * shared store would be needed to survive a restart or to coordinate replicas, and
 * adding Redis for it would contradict the guide's "no Redis" decision. The
 * consequence is stated rather than hidden: a restart resets the counters.
 */
import { ipKeyGenerator, rateLimit, type Options, type RateLimitRequestHandler } from "express-rate-limit";
import type { Request, RequestHandler, Response } from "express";

import { env } from "../../config/env.js";
import { RateLimitError } from "../../platform/errors/index.js";
import { getContext } from "../../platform/db/request-context.js";

/**
 * The identity a limit is counted against.
 *
 * `ipKeyGenerator` is `express-rate-limit`'s own helper, not a hand-rolled
 * `req.ip`. It applies the IPv6 subnet normalisation the library requires —
 * without it, a single host with a /64 prefix gets a fresh budget per address and
 * the limiter is trivially defeated.
 */
function keyFor(req: Request): string {
  const actor = getContext()?.actor;
  return actor ? `u:${actor.userId}` : `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;
}

/**
 * The options every tier shares.
 *
 * `Partial<Options>` because `express-rate-limit` fills in the rest; naming the full
 * type here would mean restating its defaults and inheriting its churn. The two
 * required keys are what make a tier buildable without a cast.
 */
type TierOptions = Partial<Options> & { windowMs: number; limit: number };

/**
 * Whether a completed request should be charged to the caller's budget.
 *
 * Wired to the library's `requestWasSuccessful`, which reads the opposite way: with
 * `skipFailedRequests` on, the counter is decremented when this returns **false**. So
 * this function answers "may I keep this request on the caller's bill?" — and the
 * library's own default answer, `statusCode < 400`, is wrong on both sides of that.
 *
 * - **4xx is the caller's doing, so it is charged.** A budget that ignores rejected
 *   requests does not bound a client stuck in a loop against a validation error.
 * - **5xx is this server's fault, so it is refunded.** A caller whose query timed out
 *   should not also be throttled for the retries that timeout provoked.
 * - **429 is refunded.** Charging a rejection makes obeying the instruction to slow
 *   down cost budget, which turns the retry advice into a penalty.
 */
function chargeable(_req: Request, res: Response): boolean {
  return res.statusCode < 500 && res.statusCode !== 429;
}

/**
 * The guarantees any limiter in this API inherits, whatever its numbers.
 *
 * Returned as `Partial<Options>`, not `TierOptions`: a guarantee set deliberately has
 * no window and no budget, because those are the two things a tier exists to supply.
 *
 * A factory rather than a shared constant, so one accidental `Object.assign` cannot
 * mutate the options of all four tiers at once.
 */
function guarantees(): Partial<Options> {
  return {
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: keyFor,
    // `handler` is used rather than a custom `message` so the response is the same
    // problem+json document every other failure produces. The library's own handler
    // answers `response.send("Too many requests, please try again later.")`, which is
    // `text/html` with no machine-readable code for a client to branch on.
    handler: (_req: Request, _res: Response, next, options) => {
      next(
        new RateLimitError("Too many requests. Try again shortly.", {
          details: {
            // `limit` can be a middleware in express-rate-limit; this deployment
            // always configures a number, and `String()` covers both without the
            // detail field becoming a union the error schema has to special-case.
            limit: String(options.limit),
            windowMs: options.windowMs,
            retryAfterSeconds: Math.ceil(options.windowMs / 1000),
          },
        }),
      );
    },
    // Refund what was not the caller's fault — see `chargeable`. Without this, a
    // limiter charges a rejected request too, and recovery gets slower the harder the
    // client tries.
    skipFailedRequests: true,
    requestWasSuccessful: chargeable,
  };
}

/**
 * Builds one tier.
 *
 * Exported so a test can build a limiter with a two-request budget and assert the
 * 429 shape; the four tiers below are this function with production numbers.
 *
 * The caller's options are spread **over** the shared guarantees, not under them, and
 * that ordering is the point of this function. An earlier version spread the caller's
 * options alone, which typechecked, satisfied `RequestHandler`, and handed back a
 * limiter carrying the library's defaults: an HTML body instead of a problem document,
 * `X-RateLimit-*` instead of draft-7 headers, IP keying for every tier, and no
 * exemption for failed requests. Each of those is documented above as a property of
 * "a limiter in this API", and each was silently absent for every caller — including
 * the four production tiers, which went through a separate `baseOptions` helper while
 * `createRateLimit` bypassed it entirely.
 */
export function createRateLimit(options: TierOptions): RateLimitRequestHandler {
  return rateLimit({ ...guarantees(), ...options });
}

/** Applies the window/limit overrides from the environment (§5.6). */
function windowMsFor(base: number): number {
  const override = env.RATE_LIMIT_WINDOW_MS_OVERRIDE;
  return override !== undefined && override > 0 ? override : base;
}

/* ------------------------------------------------------------------- tiers */

/** Backstop on every request. Mounted in `app.ts`, outside the API base path. */
export const globalRateLimit: RequestHandler = createRateLimit({
  windowMs: windowMsFor(env.RATE_LIMIT_WINDOW_MS),
  limit: env.RATE_LIMIT_MAX,
});

/**
 * `/auth/*`. Tight.
 *
 * Keyed by the address in practice: an unauthenticated request has no actor, so
 * `keyFor` falls through to `ipKeyGenerator`. Credential stuffing is measured in
 * attempts per source, so that is the right key here — the actor key is only the
 * better one *because* the actor is known, and on this tier it is not.
 */
export const authRateLimit: RequestHandler = createRateLimit({
  windowMs: env.RATE_LIMIT_AUTH_WINDOW_MS,
  limit: env.RATE_LIMIT_AUTH_MAX,
});

/** Mutating verbs. A bulk `POST` with 500 lines costs far more than a `GET`. */
export const writeRateLimit: RequestHandler = createRateLimit({
  windowMs: env.RATE_LIMIT_WRITE_WINDOW_MS,
  limit: env.RATE_LIMIT_WRITE_MAX,
  skip: (req) => !isMutating(req.method),
});

/** Free-text search and patient-ID lookup — the record-enumeration vector. */
export const searchRateLimit: RequestHandler = createRateLimit({
  windowMs: env.RATE_LIMIT_SEARCH_WINDOW_MS,
  limit: env.RATE_LIMIT_SEARCH_MAX,
  skip: (req) => !looksLikeSearch(req),
});

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isMutating(method: string): boolean {
  return MUTATING.has(method.toUpperCase());
}

/**
 * Heuristic for "this request searches".
 *
 * A path segment or query parameter, not the `Search` header — this is about what
 * the client asked for, and a header can be spoofed to dodge the limit.
 */
export function looksLikeSearch(req: Request): boolean {
  const path = req.path.toLowerCase();
  if (path.includes("/search") || path.endsWith("/lookup")) return true;
  if (path.includes("patient-lookup")) return true;

  const keys = Object.keys(req.query);
  return (
    keys.includes("q") ||
    keys.includes("query") ||
    keys.includes("search") ||
    keys.includes("term") ||
    keys.includes("emrId")
  );
}
