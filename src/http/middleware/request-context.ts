/**
 * Request context — the outermost middleware. ADR-002 layer 1.
 *
 * Assigns a request id, opens the `AsyncLocalStorage` scope that the Prisma
 * extension reads, and guarantees a scope exists for every request regardless of
 * what route handles it.
 *
 * It must be registered FIRST, before `pino-http` and before anything that might
 * touch the database: a query issued before the scope exists throws
 * `TenantContextMissingError` rather than running unscoped.
 */
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

import { logger } from "../../config/logger.js";
import {
  getContext,
  runWithContext,
  updateContext,
  type RequestContext,
} from "../../platform/db/request-context.js";

/** Header carrying the correlation id, in both directions. */
export const REQUEST_ID_HEADER = "x-request-id";

/**
 * Inbound ids are echoed only if they look like ids.
 *
 * An unvalidated `x-request-id` reaches the log stream and, in most log viewers,
 * is rendered as text. A value containing newlines or ANSI escapes is a log
 * injection vector, and it would also let a client pin thousands of requests to
 * one id. 8–64 chars of `[A-Za-z0-9_-]` is enough for any tracer's trace id and
 * nothing else.
 */
const INBOUND_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Whether an inbound `x-request-id` may be echoed.
 *
 * Exported so the rule can be tested against values no HTTP client will let you put
 * on the wire. Node's own header validation rejects a value containing a newline
 * before the request leaves the process, so those cases cannot be exercised through
 * a real socket — but a proxy, a `curl` build with laxer validation, or a client
 * speaking HTTP/1.1 directly can all send one, and the log store is what has to
 * survive it.
 */
export function isAcceptableRequestId(value: string): boolean {
  return INBOUND_ID.test(value);
}

function resolveRequestId(req: Request): string {
  const inbound = req.get(REQUEST_ID_HEADER);
  return inbound !== undefined && isAcceptableRequestId(inbound) ? inbound : randomUUID();
}

/** Express request carrying the context the middleware installed. */
export interface ContextualRequest extends Request {
  context: RequestContext;
}

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const context: RequestContext = {
    requestId: resolveRequestId(req),
    startedAt: performance.now(),
  };

  // Echoed before `next()` so even a handler that throws synchronously has it on
  // the wire by the time the error middleware runs.
  res.setHeader("X-Request-Id", context.requestId);

  // Express invokes `next()` synchronously, so every downstream layer — and every
  // async continuation inside it — inherits this store.
  runWithContext(context, () => {
    (req as ContextualRequest).context = context;
    next();
  });
}

/* --------------------------------------------------------------- accessors */

/** The active context, or `undefined` outside a request (a job, a script). */
export function currentContext(): RequestContext | undefined {
  return getContext();
}

/** Milliseconds since the request started. Monotonic, so a clock step is harmless. */
export function elapsedMs(context: RequestContext = getContext() ?? fallbackContext()): number {
  return Math.round(performance.now() - context.startedAt);
}

function fallbackContext(): RequestContext {
  return { requestId: "no-request", startedAt: performance.now() };
}

/**
 * Records the route that handled the request.
 *
 * Called by the router after a match. `requestContext.tags` is what the error
 * handler groups by, so `/patients/:emrId` and `/patients/:id` stay one group
 * rather than becoming thousands of distinct ones.
 */
export function tagRoute(pattern: string): void {
  updateContext({ tags: { route: pattern } });
}

/** Convenience for handlers that want to log with the current request's id. */
export function logWithContext(payload: Record<string, unknown>, message: string): void {
  logger.info({ ...payload, requestId: getContext()?.requestId }, message);
}
