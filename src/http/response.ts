/**
 * Response helpers — the only place that writes a success or error body.
 *
 * Two rules the whole API obeys:
 *
 *  1. **Success is always `{ data, meta? }`.** The frontend has no network layer
 *     yet (§1.1), so the envelope is chosen here and every module uses these
 *     functions. `Paginated<T>` already has this shape, so a list response and a
 *     single-resource response differ only in whether `meta` is present.
 *
 *  2. **Failure is always RFC 9457 `application/problem+json`** rendered from
 *     `AppError`. The error middleware never hand-builds a body.
 *
 * Every successful response also carries `Cache-Control: no-store`. These bodies
 * are patient records; a shared proxy caching `GET /patients/EMR/16/05/0001`
 * because it looked like any other JSON GET is a reportable disclosure, and the
 * safe default costs one header.
 */
import type { Response } from "express";

import { toAppError, type AppError, type FieldIssue } from "../platform/errors/index.js";
import type { Paginated } from "../shared/pagination.js";

/* ---------------------------------------------------------------- success */

export interface SuccessMeta {
  /** ETag of the representation, so a client can revalidate cheaply. */
  etag?: string;
  /** Wall-clock cost, surfaced in the body for slow-endpoint triage. */
  tookMs?: number;
  /** Anything a module needs to hand back alongside the data. */
  [key: string]: unknown;
}

/**
 * 200 with `{ data, meta? }`.
 *
 * `etag` is moved to the `ETag` header and stripped from the body. A validator that
 * lives only in the payload is one a cache ignores and a client cannot use for a
 * conditional request; having it in both places means two answers to "what is the
 * validator", and one of them is wrong the day a representation changes.
 */
export function ok<T>(res: Response, data: T, meta?: SuccessMeta): void {
  noStore(res);
  if (meta === undefined) {
    res.status(200).json({ data });
    return;
  }

  if (meta.etag !== undefined) {
    res.setHeader("ETag", meta.etag);
    const { etag: _etag, ...rest } = meta;
    // An `etag`-only meta would otherwise leave `"meta": {}` in the body, which
    // reads as "there is metadata" to a client checking for the key.
    res.status(200).json(Object.keys(rest).length === 0 ? { data } : { data, meta: rest });
    return;
  }

  res.status(200).json({ data, meta });
}

/**
 * 201 with a `Location` header.
 *
 * The resource is returned in the body as well as the `Location` header, so a
 * client that already has the row does not need a second round trip to fill a
 * form from a create response.
 */
export function created<T>(res: Response, data: T, location?: string): void {
  noStore(res);
  if (location !== undefined) res.setHeader("Location", location);
  res.status(201).json({ data });
}

/** 202 — the work was accepted but a job will finish it. */
export function accepted<T>(res: Response, data: T, meta?: SuccessMeta): void {
  noStore(res);
  res.status(202).json(meta === undefined ? { data } : { data, meta });
}

/** 204. No body — a successful DELETE or an idempotent PUT that changed nothing. */
export function noContent(res: Response): void {
  noStore(res);
  res.status(204).end();
}

/** 200 for an already-built `Paginated<T>` envelope. */
export function sendPaginated<T>(res: Response, page: Paginated<T>): void {
  noStore(res);
  res.status(200).json(page);
}

/* ----------------------------------------------------------------- errors */

/**
 * RFC 9457 problem document.
 *
 * `instance` carries the request path and `requestId` is echoed as a problem
 * extension, so a support ticket quoting an error code is traceable to the log
 * line that has the stack trace.
 */
export interface ProblemDocument {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  code: string;
  requestId?: string;
  errors?: Record<string, string | number | boolean | null>;
  issues?: FieldIssue[];
}

/** Renders an `AppError` — or anything at all — as a problem document. */
export function problemDocument(err: unknown, requestId?: string, instance?: string): ProblemDocument {
  const appError: AppError = toAppError(err);
  const doc = appError.toJSON();
  return {
    ...doc,
    code: appError.code,
    ...(instance === undefined ? {} : { instance }),
    ...(requestId === undefined ? {} : { requestId }),
  } as ProblemDocument;
}

/** Writes a problem document with the right status and content type. */
export function sendProblem(res: Response, err: unknown, requestId?: string): AppError {
  const appError = toAppError(err);
  const instance = res.req.originalUrl || undefined;
  // Errors must not be cached either: a 401 body replayed from cache looks like
  // a successful authentication to a shared machine.
  noStore(res);
  res
    .status(appError.status)
    .type("application/problem+json")
    .json(problemDocument(appError, requestId, instance));
  return appError;
}

/* ---------------------------------------------------------------- helpers */

/**
 * `no-store` on every response the API produces.
 *
 * `no-cache` would still allow storage; only `no-store` forbids it outright,
 * which is what patient data requires.
 */
export function noStore(res: Response): void {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
}
