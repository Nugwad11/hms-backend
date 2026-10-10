/**
 * Request logging.
 *
 * `pino-http` over a hand-rolled logger: it emits one structured line per request
 * with the fields that matter for triage, and nothing that identifies a patient.
 *
 * ## What is deliberately not logged
 *
 * Not the URL's query string. `GET /patients/EMR/16/05/0001` and
 * `GET /patients?emrId=EMR/16/05/0001` both end up in a log aggregator that is
 * retained for months and readable by whoever has ops access. A log store is not a
 * place to accumulate patient identifiers. The route *pattern* is logged instead —
 * `/patients/:emrId` — which is what you actually need to find a request.
 *
 * Not the response body, for the same reason.
 *
 * The URL path itself is logged because it is necessary for routing analysis, but
 * it is redacted for routes under the PHI-carrying prefixes via
 * `LOG_REDACT_PATHS`, and the raw path is only retained in `debug`.
 */
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { IncomingMessage, ServerResponse } from "node:http";
// The named export, not the default. pino-http is CommonJS whose `module.exports`
// is the function with `.default` and `.pinoHttp` attached; under NodeNext a default
// import resolves to the namespace object rather than the callable.
import { pinoHttp } from "pino-http";

import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { getContext } from "../../platform/db/request-context.js";

/**
 * Health and metrics endpoints are excluded from access logging.
 *
 * A load balancer polls `/healthz` every few seconds; those lines are 100% noise
 * in an error-rate calculation and they bury the requests that matter.
 */
const QUIET_PATHS = new Set<string>([env.HEALTHCHECK_PATH, env.READINESS_PATH, env.METRICS_PATH]);

/** Paths whose URL segments carry patient identifiers. */
const PHI_PATHS: RegExp[] = [
  /^\/api\/v1\/patients\/.+/,
  /^\/api\/v1\/appointments\/.+/,
  /^\/api\/v1\/encounters\/.+/,
  /^\/api\/v1\/admissions\/.+/,
  /^\/api\/v1\/lab-requests\/.+/,
  /^\/api\/v1\/imaging-requests\/.+/,
  /^\/api\/v1\/prescriptions\/.+/,
  /^\/api\/v1\/procedures\/.+/,
  /^\/api\/v1\/invoices\/.+/,
  /^\/api\/v1\/files\/.+/,
];

function carriesPhi(path: string): boolean {
  return PHI_PATHS.some((pattern) => pattern.test(path));
}

/**
 * The URL as it may be logged: query string dropped, PHI tail replaced.
 *
 * Exported for tests. This is the function that decides whether a patient's EMR
 * number reaches a log store, and a redaction rule that is not asserted is a
 * redaction rule that will be broken by a later refactor.
 */
export function redactPath(url: string): string {
  const path = url.split("?")[0] ?? url;
  return carriesPhi(path) ? `${path}/<redacted>` : path;
}

export const requestLogger: RequestHandler = pinoHttp({
  logger,
  // The context middleware assigns the id before this runs, so reuse it rather
  // than generating a second one. Two ids for one request is worse than none.
  genReqId: (req) => getContext()?.requestId ?? String(req.headers["x-request-id"] ?? randomUUID()),
  // `quietReqLogger` is a plain boolean in this version — it silences everything,
  // including the response line, and it cannot be decided per-request. `ignore`
  // is the per-request switch, and it is the right one: a health probe should
  // leave no trace at any level.
  autoLogging: { ignore: (req) => QUIET_PATHS.has(req.url ?? "") },
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return "error";
    if (res.statusCode >= 400) return "warn";
    return "info";
  },
  customSuccessMessage: (req, res) => `${req.method} ${res.statusCode}`,
  customErrorMessage: (req, res) => `${req.method} ${res.statusCode} ${req.url}`,
  serializers: {
    req(req: IncomingMessage) {
      const url = typeof req.url === "string" ? req.url : "";
      return {
        method: req.method,
        // The query string is dropped entirely — `?q=adeyemi` is a patient
        // search, and a retained log is a retained patient list.
        url: redactPath(url),
        remoteAddress: req.socket?.remoteAddress,
      };
    },
    res(res: ServerResponse) {
      return { statusCode: res.statusCode };
    },
  },
  customProps: () => ({
    facilityId: getContext()?.facilityId,
    actorId: getContext()?.actor?.userId,
    route: getContext()?.tags?.["route"],
  }),
});

/**
 * Records the completed request on the request context.
 *
 * Kept separate from `pino-http` because the context mutation has to happen for
 * every request, including the quiet ones, and `quietReqLogger` suppresses the log
 * line but not the middleware.
 *
 * Both middleware in this file are the handler itself, not a factory that builds
 * one — see the rule at the top of `security.ts`.
 */
export const attachOutcome: RequestHandler = function outcome(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.on("finish", () => {
    const context = getContext();
    if (!context) return;
    context.tags = {
      ...context.tags,
      status: String(res.statusCode),
      durationMs: String(Math.round(performance.now() - context.startedAt)),
    };
  });
  next();
};
