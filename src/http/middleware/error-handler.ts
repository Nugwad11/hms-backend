/**
 * The terminal error handler — RFC 9457 `problem+json`.
 *
 * Mounted LAST, after every route. Express identifies an error handler by arity
 * (four parameters), so `_next` is unused but mandatory.
 *
 * Its job is to guarantee three things:
 *   1. the client never sees a stack trace, a SQL fragment, or a Prisma code
 *   2. the log line carries enough to find the real cause
 *   3. a thrown value of ANY shape becomes a well-formed problem document
 *
 * That third point is why normalisation happens here rather than being expected
 * of every handler. A bug in one module must not be able to produce a 200 with an
 * HTML error page, or a response with no body at all.
 */
import type { ErrorRequestHandler } from "express";

import { logger } from "../../config/logger.js";
import { translatePrismaError } from "../../platform/db/prisma.js";
import { getContext } from "../../platform/db/request-context.js";
import {
  BadRequestError,
  PayloadTooLargeError,
  toAppError,
  type AppError,
} from "../../platform/errors/index.js";
import { sendProblem } from "../response.js";

/**
 * Errors thrown by `express.json()` / `urlencoded()` before any route runs.
 *
 * These arrive as a plain `Error`/`SyntaxError` with a `status` and a `type` set
 * by body-parser. Without this branch a malformed JSON body would be reported as
 * an internal server error, which sends an operator hunting a bug that does not
 * exist and tells the caller nothing about what they sent wrong.
 */
interface BodyParserError extends Error {
  status?: number;
  statusCode?: number;
  type?: string;
}

function translateBodyParserError(err: unknown): AppError | undefined {
  if (!(err instanceof Error)) return undefined;
  const candidate = err as BodyParserError;
  const status = candidate.status ?? candidate.statusCode;

  if (candidate.type === "entity.too.large" || status === 413) {
    return new PayloadTooLargeError("The request body exceeds the permitted size.");
  }
  if (candidate.type === "encoding.unsupported" || candidate.type === "charset.unsupported") {
    return new BadRequestError("The request body uses an unsupported character encoding.");
  }
  if (candidate.type === "entity.parse.failed" || candidate instanceof SyntaxError) {
    return new BadRequestError("The request body is not valid JSON.");
  }
  return undefined;
}

/**
 * Normalises a thrown value into an `AppError`.
 *
 * Body-parser and Prisma errors are recognised first; everything else goes
 * through `toAppError`, which already folds in `ZodError` and turns anything
 * unrecognised into a generic `InternalError` so an internal message cannot leak.
 */
function normalise(err: unknown): AppError {
  return translateBodyParserError(err) ?? toAppError(translatePrismaError(err));
}

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const context = getContext();
  const requestId = context?.requestId;
  // `ErrorRequestHandler` types its first parameter as `any`, which would silently
  // let an untyped value reach the logger. Re-declaring it as `unknown` here is
  // what keeps `normalise` and pino's serialiser honest.
  const thrown: unknown = err;
  const appError = normalise(thrown);

  /* ---- log ---- */

  const logPayload = {
    requestId,
    err: thrown,
    code: appError.code,
    status: appError.status,
    method: req.method,
    path: req.originalUrl,
    route: context?.tags?.["route"],
    facilityId: context?.facilityId,
    actorId: context?.actor?.userId,
  };

  if (appError.status >= 500) {
    logger.error(logPayload, "request failed");
  } else if (appError.status === 429 || appError.status === 401 || appError.status === 403) {
    // Expected and worth counting, but not an incident.
    logger.warn(logPayload, "request rejected");
  } else {
    logger.info(logPayload, "request rejected");
  }

  /* ---- respond ---- */

  // Once the status line is sent there is nothing left to negotiate; all that is
  // left is to stop the socket being held open by an unhandled error.
  if (res.headersSent) {
    logger.warn(
      { requestId, err: thrown },
      "error raised after the response started; cannot send a problem document",
    );
    res.end();
    return;
  }

  sendProblem(res, appError, requestId);
};
