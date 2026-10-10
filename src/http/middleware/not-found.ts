/**
 * The 404/405 handler.
 *
 * Mounted after every router but before the error handler. It exists so an unmatched
 * path produces the same `problem+json` shape as every other failure — an unmatched
 * URL is the single most common thing an attacker or a misconfigured client hits,
 * and it must not be the one response that looks different.
 *
 * ## Method-not-allowed
 *
 * An unmatched `POST /patients` where only `GET` and `PATCH` exist yields 405 with
 * an `Allow` header. The list is derived from the routes actually registered rather
 * than maintained by hand: a stale `Allow` header is a specification the client will
 * trust, so it has to come from the same place the routes come from.
 *
 * ## Why the route table is recorded rather than introspected
 *
 * Express 5 does not keep a `use()` mount's path on the layer. `Layer` stores the
 * registered pattern inside the closure built by `matcher(path)`; the `layer.path`
 * property is overwritten with the *matched* substring during routing and is
 * `undefined` for anything that has not matched. There is therefore nothing to read
 * back — the information is gone by the time a request fails.
 *
 * So `router.ts`, which is the only place that knows a mount's prefix, hands it to
 * `recordRoutes()` at mount time, and the handler reads what was recorded. The cost
 * is one rule for module authors, stated in `router.ts`: a module router registers
 * its routes directly rather than nesting another router inside it, because a nested
 * router's own prefix is unrecoverable and a 405 would then be reported against the
 * outer prefix only. §4.2's anatomy satisfies this.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

import { BadRequestError, NotFoundError } from "../../platform/errors/index.js";

/** Registered path pattern → the methods it answers. */
const ROUTE_TABLE = new Map<string, Set<string>>();

/** Anything carrying a route table. `Router` structurally, so tests can pass a stub. */
interface Routable {
  stack?: unknown[];
}

/**
 * Records every route a mounted router declares, under `prefix`.
 *
 * Called by `router.ts`'s mount helper. Idempotent: mounting the same router twice
 * re-records the same entries, which is what lets `createApp()` be called more than
 * once in a test process without the table growing.
 *
 * Nested routers are NOT descended into. A nested router's prefix is not recoverable
 * from its layer, so descending would record paths that are wrong by construction —
 * and a wrong `Allow` header is worse than no `Allow` header.
 */
export function recordRoutes(prefix: string, handler: Routable): void {
  for (const layer of handler.stack ?? []) {
    const route = asRoute(layer);
    if (route === undefined) continue;
    const pattern = joinPath(prefix, route.path);
    const methods = ROUTE_TABLE.get(pattern) ?? new Set<string>();
    for (const method of route.methods) {
      // `Route.methods` keys are lower-case (`{ get: true }`); an `Allow` header
      // carries upper-case verbs, and RFC 9110 names them that way.
      const verb = method.toUpperCase();
      // `HEAD` is implied by every `GET` and is never listed separately.
      if (verb === "HEAD") continue;
      methods.add(verb);
    }
    ROUTE_TABLE.set(pattern, methods);
  }
}

/** Registers a single route's methods without a router — for tests and for scripts. */
export function recordRouteMethods(prefix: string, path: string, methods: string[]): void {
  const pattern = joinPath(prefix, path);
  const existing = ROUTE_TABLE.get(pattern) ?? new Set<string>();
  for (const method of methods) {
    // Upper-case *before* the comparison. Testing `method !== "HEAD"` on the raw
    // argument drops only the upper-case spelling, so a caller passing `"head"` — the
    // spelling `recordRoutes` reads out of `Route.methods` — would list `HEAD` in
    // `Allow` while the route table built from real Express layers omitted it.
    const verb = method.toUpperCase();
    if (verb === "HEAD") continue;
    existing.add(verb);
  }
  ROUTE_TABLE.set(pattern, existing);
}

/** The recorded methods for `path`, sorted. Empty when nothing is registered. */
export function allowedMethods(path: string): string[] {
  const methods = new Set<string>();
  for (const [pattern, registered] of ROUTE_TABLE) {
    if (!matches(pattern, path)) continue;
    for (const method of registered) methods.add(method);
  }
  return [...methods].sort();
}

/** Forgets every recorded route. Test-only; a stale table would assert a stale `Allow`. */
export function resetRouteTable(): void {
  ROUTE_TABLE.clear();
}

/* ---------------------------------------------------------------- handler */

/** Terminal 404/405. Mount last, before `errorHandler`. */
export const notFoundHandler: RequestHandler = function notFound(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const allow = allowedMethods(req.path);
  if (allow.length > 0) {
    const allowHeader = allow.join(", ");
    res.setHeader("Allow", allowHeader);
    next(
      new NotFoundError("Endpoint", `${req.method} ${req.originalUrl}`, {
        status: 405,
        code: "method_not_allowed",
        details: { allow: allowHeader },
      }),
    );
    return;
  }
  next(new NotFoundError("Endpoint", `${req.method} ${req.originalUrl}`));
};

/* ------------------------------------------------------------- internals */

interface MethodRoute {
  path: string | string[];
  /** Upper-case HTTP verbs, as named by `Route.methods`. */
  methods: string[];
}

/** Narrows an Express router layer to one carrying a route. */
function asRoute(layer: unknown): MethodRoute | undefined {
  if (typeof layer !== "object" || layer === null) return undefined;
  const route = (layer as { route?: unknown }).route;
  if (typeof route !== "object" || route === null) return undefined;
  const candidate = route as { path?: unknown; methods?: unknown };
  if (typeof candidate.path !== "string" && !Array.isArray(candidate.path)) return undefined;
  if (typeof candidate.methods !== "object" || candidate.methods === null) return undefined;
  return {
    path: candidate.path as string | string[],
    /**
     * `Route.methods` is a `{ get: true }` map, **not** an array.
     *
     * Verified by printing a real layer (`scripts/probe-route-layer.ts`) rather than
     * assumed: an earlier version of this function tested `Array.isArray(methods)`,
     * found false for every route, and returned `undefined` — so the route table
     * stayed permanently empty and every 405 degraded to a 404. The check read as a
     * deliberate type guard, so nothing about it looked wrong.
     */
    methods: Object.keys(candidate.methods),
  };
}

/** `/api/v1` + `/meta` + `/today`. Trailing slashes collapsed, never doubled. */
function joinPath(prefix: string, path: string | string[]): string {
  const tail = Array.isArray(path) ? path[0] ?? "" : path;
  const left = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  if (tail === "" || tail === "/") return left;
  return `${left}${tail.startsWith("/") ? tail : `/${tail}`}`;
}

/**
 * Compares a registered route path against the requested path.
 *
 * The rules below are not guesses about how Express routes; they were read off a live
 * Express 5 router by `scripts/probe-wildcard-routes.ts`, because EMR ids in this
 * system are `EMR/16/05/0001` — four segments — and no segment-wise comparison can
 * decide what a route containing one answers. That probe established:
 *
 *   `/patients/:emrId`  exactly one segment; `…/EMR/16/05/0001` is a 404
 *   `/patients/*emrId`  one **or more** segments; `/patients` and `/patients/` are 404
 *   `/patients/{*emrId}` also matches the empty case, which `/patients/` exercises
 *   a bare `*`            rejected at registration — path-to-regexp demands a name
 *
 * A wildcard segment is only ever terminal, and it consumes the rest of the path.
 * Anything this function cannot account for returns false, which costs a 404 instead
 * of a 405 — the safe direction, since a wrong `Allow` is a claim about what the API
 * does.
 */
function matches(registered: string, requested: string): boolean {
  const pattern = registered.split("/");
  // One trailing slash is optional: Express's `strict routing` is off, so
  // `/patients/abc/` matches `/patients/:emrId`. Exactly one — `/patients/abc//` is a
  // 404, and treating it as a match would advertise a route that does not exist.
  const requested0 = requested.split("/");
  const actual = requested0.length > 1 && requested0.at(-1) === "" ? requested0.slice(0, -1) : requested0;

  for (let i = 0; i < pattern.length; i++) {
    const segment = pattern[i] ?? "";
    const last = i === pattern.length - 1;

    if (isWildcard(segment)) {
      // Greedy to the end, which is what Express does. Only the trailing `{…}` form is
      // allowed to match nothing; `*name` needs at least one segment, so `/patients`
      // does not answer to `/patients/*emrId`.
      if (!last) return false;
      const remaining = actual.length - i;
      return segment.startsWith("{") ? remaining >= 0 : remaining >= 1;
    }

    if (i >= actual.length) return false;
    if (segment.startsWith(":")) {
      // A `:param` segment matches one non-empty segment and nothing more.
      if ((actual[i] ?? "") === "") return false;
    } else if (segment !== actual[i]) {
      return false;
    }
  }

  return actual.length === pattern.length;
}

/** `*name` or the optional `{*name}` form. */
function isWildcard(segment: string): boolean {
  const inner = segment.startsWith("{") && segment.endsWith("}") ? segment.slice(1, -1) : segment;
  return inner.startsWith("*");
}

/* ------------------------------------------------------- malformed payloads */

/**
 * Guards against a body that arrived with the wrong content type.
 *
 * A handler that does `req.body.something` on an empty object gets a validation
 * error naming a field the client never sent, which is a confusing way to learn
 * that `Content-Type: application/json` was missing. This turns it into one clear
 * message, and only for routes that genuinely require a body — a `GET` with no body
 * is not an error.
 */
export const requireJsonBody: RequestHandler = function jsonBody(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const hasBody =
    req.headers["content-length"] !== undefined || req.headers["transfer-encoding"] !== undefined;
  if (!hasBody) {
    next(
      new BadRequestError("A JSON request body is required.", {
        details: { body: "send Content-Type: application/json with a JSON object" },
      }),
    );
    return;
  }
  if (req.body === undefined || req.body === null || Object.keys(req.body as object).length === 0) {
    next(
      new BadRequestError("A JSON request body is required.", {
        details: { body: "the body was empty" },
      }),
    );
    return;
  }
  next();
};
