/**
 * Test-only helpers for asserting on an HTTP response.
 *
 * `supertest` declares `Response.body` as `any`, because the shape of a body
 * belongs to whichever handler produced it and the library cannot know it. Reaching
 * through it directly — `response.body.checks.database.status` — is therefore an
 * `any` read at every hop, which `no-unsafe-member-access` rightly refuses: the
 * assertion would be checking properties that do not exist as far as the compiler
 * is concerned, and would keep passing if the shape changed.
 *
 * `body<T>` puts the single unavoidable cast in one named place. Each test then
 * states the shape it expects, so a response that stops matching is a type error at
 * the call site instead of a `toBeUndefined()` that silently passes.
 */
import type { Response } from "supertest";

import type { ProblemDocument } from "../http/response.js";

/** The parsed body of a response, as the shape the caller asserts on. */
export function body<T>(response: Response): T {
  return response.body as T;
}

/** A problem document, which is what every failure in this API produces. */
export function problem(response: Response): ProblemDocument {
  return body<ProblemDocument>(response);
}

/** One entry of the `/readyz` `checks` map. */
export interface ReadinessCheck {
  status: "ok" | "warn" | "fail";
  detail?: string;
  applied?: number;
}

/** The `/readyz` body. */
export interface Readiness {
  status: "ready" | "degraded";
  checks: Record<string, ReadinessCheck>;
}

/** The `/healthz` body. */
export interface Health {
  status: "ok";
  version: string;
  uptimeSeconds: number;
  timestamp?: string;
}

/** A `{ data, meta? }` success envelope, narrowed to the payload the test cares about. */
export function data<T>(response: Response): T {
  return body<{ data: T }>(response).data;
}

/**
 * The first configured CORS origin.
 *
 * `CORS_ORIGINS` is a non-empty list by construction — the schema enforces at least
 * one — but `noUncheckedIndexedAccess` cannot know that, and asserting on
 * `string | undefined` would make every `.set("Origin", …)` in the suite carry a
 * non-null assertion. One throw here beats a dozen of those.
 */
export function allowedOrigin(origins: readonly string[]): string {
  const first = origins[0];
  if (first === undefined) throw new Error("CORS_ORIGINS is empty; env.ts should have rejected it.");
  return first;
}