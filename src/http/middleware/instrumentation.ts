/**
 * Route tagging and HTTP metrics.
 *
 * Two jobs that have to happen together, because both need the same fact — which
 * *route pattern* handled the request — and that fact is only available after
 * Express has finished matching:
 *
 *   1. Prometheus counters/histograms labelled by route.
 *   2. The `route` tag on the request context, which the error handler groups by
 *      and the access log prints.
 *
 * ## Why the pattern, never the path
 *
 * `GET /patients/EMR/16/05/0001` as a metric label creates one time series per
 * patient: unbounded cardinality, and a list of your patients in the metrics store.
 * `/patients/:emrId` is one series that answers the only question the metric exists
 * to answer — is this endpoint slow, and is it erroring.
 *
 * ## How the pattern is reconstructed
 *
 * Express exposes the innermost matched route as `req.route`, but not the chain of
 * `use()` mounts that led to it, and it resets `req.baseUrl` on the way back out.
 * So the mount path is recorded explicitly: `tagMount()` is registered as the first
 * handler of each module mount in `router.ts`, which is the only place that knows
 * the prefix. The two halves are joined once, on `finish`.
 *
 * Registering the `finish` listener early — before `pino-http` — is deliberate.
 * Node runs `finish` listeners in registration order, and `pino-http` reads the
 * route tag when it writes its line, so a listener added later would leave every
 * access log saying `unmatched`.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

import { env } from "../../config/env.js";
import { observeResponse, requestFinished, requestStarted } from "../routes/metrics.js";
import { tagRoute } from "./request-context.js";
import { getContext, updateContext } from "../../platform/db/request-context.js";

/**
 * Never counted.
 *
 * The health and metrics endpoints are polled by machines on a fixed schedule, so
 * they dominate the request count while telling an operator nothing. Excluding them
 * keeps the error rate and the p99 about requests that came from a client.
 */
const UNOBSERVED = new Set<string>([env.HEALTHCHECK_PATH, env.READINESS_PATH, env.METRICS_PATH]);

/** The label used when nothing matched — a 404 or a 401 before routing. */
export const UNMATCHED_ROUTE = "unmatched";

/**
 * Records the mount prefix for the module this request entered.
 *
 * Must be the first handler in a mount: it has to run before the route handler it
 * annotates, and before any handler that might end the request early.
 */
export function tagMount(mountPath: string): RequestHandler {
  return function mount(_req: Request, _res: Response, next): void {
    updateContext({ tags: { ...getContext()?.tags, mount: mountPath } });
    next();
  };
}

/**
 * Counts the request and tags the context on completion.
 *
 * Mounted immediately after `requestContext`/`auditContext` and before the access
 * logger. One listener for all of it: two listeners would each have to guess at the
 * other's timing, and the in-flight gauge would drift if they did.
 */
export const instrumentation: RequestHandler = function instrument(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const observed = !UNOBSERVED.has(req.path);
  const startedAt = performance.now();
  if (observed) requestStarted();

  res.on("finish", () => {
    const pattern = observed ? routePattern(req) : "";
    // Tagged even when unobserved so an error from `/healthz` still has a route to
    // group under; `pino-http` suppresses those lines but the error handler does not.
    tagRoute(pattern);
    if (!observed) return;
    requestFinished();
    observeResponse(req.method, pattern, res.statusCode, Math.round(performance.now() - startedAt));
  });

  next();
};

/**
 * `API_BASE_PATH` + mount prefix + innermost route path.
 *
 * `/api/v1` + `/patients` + `/:emrId`. Falls back to the mount prefix alone when no
 * route matched, which is the honest answer for `POST /patients` when only
 * `GET /patients` exists — that request really did fail at the `/patients` level.
 */
export function routePattern(req: Request): string {
  const mount = getContext()?.tags?.["mount"] ?? "";
  // `Request["route"]` is `any` in Express 5's definitions, so the value is read
  // into a typed local before its `.path` is touched.
  const matched = req.route as unknown as { path?: RoutePath } | undefined;
  return joinSegments(env.API_BASE_PATH, mount, innerPath(matched?.path));
}

/**
 * Concatenates path pieces with exactly one `/` between them.
 *
 * Plain template concatenation produced `/api/v1//today` for a mount tag of `"/"`. Both
 * are label values, so both silently become separate time series — the failure this
 * function exists to prevent, reintroduced by the join itself.
 */
function joinSegments(...parts: string[]): string {
  const cleaned = parts
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter((part) => part !== "");
  return `/${cleaned.join("/")}`;
}

/** `Route.path` is a string, an array of strings, or a RegExp. */
type RoutePath = string | string[] | RegExp;

/** Normalises `Route.path` to a string, or `""` for a pattern that is not expressible. */
function innerPath(path: RoutePath | undefined): string {
  if (typeof path === "string") return path;
  if (Array.isArray(path)) return path[0] ?? "";
  // A RegExp route (a wildcard, say) has no template to log. Falling back to the
  // mount prefix keeps the label bounded instead of labelling every match with the
  // pattern's own source, which would be a different series per distinct regex.
  return "";
}
