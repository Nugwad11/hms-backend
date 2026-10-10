/**
 * Request validation — Zod in, typed `req` out.
 *
 * A module declares the shape it accepts and the middleware enforces it before the
 * handler runs. That ordering is the point: a handler may assume `req.body` is
 * parsed, `req.query` is coerced, and a missing required field has already become
 * a 422 naming the field — so no handler starts with a defensive `if (!body.x)`
 * and no handler forgets to check.
 *
 * ```ts
 * router.post("/lab-requests", validate({ body: createLabRequestSchema }), handler);
 * // inside the handler, with no cast:
 * req.body.patientId   // string
 * ```
 *
 * Validated output replaces the raw input. This matters most for `query`, where
 * every value arrives as a string: without the swap, `req.query.limit` is `"50"`
 * and `limit + 1` is `"501"`.
 *
 * ## Strict or lenient?
 *
 * Query is **stripped**, not strict. A browser link or a future frontend version
 * will send parameters this server does not know yet, and rejecting the whole
 * request for an unrecognised query key turns a harmless addition into an outage.
 * Unknown keys are dropped. Body and params are **strict**: an unexpected key in a
 * write is far more often a typo'd field name (`emr_id` vs `emrId`) that would
 * otherwise be silently discarded, losing the value the user typed.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ParamsDictionary } from "express-serve-static-core";
import { ZodError, type ZodType } from "zod";

import { parseOrThrow } from "../../platform/errors/index.js";

/** The four input locations a route can declare. */
export interface ValidationSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
  headers?: ZodType;
}

/**
 * `req` after validation, with its input locations carrying the schemas' output.
 *
 * The mutation below assigns `ZodType["_output"]` into Express's generic slots, so
 * the slot types have to be widened to accept whatever a schema produced. A route
 * handler that wants the precise type names it at the call site instead:
 *
 * ```ts
 * const q = validateQuery(listSchema);
 * router.get("/x", validate({ query: listSchema }), (req, res) => {
 *   const { limit, cursor } = listSchema.parse(req.query);
 * });
 * ```
 *
 * Re-parsing is cheap and this keeps the middleware free of per-route generics,
 * which would otherwise erase route-level type inference across the whole app.
 */
export type ValidatedRequest = Request<ParamsDictionary, unknown, unknown, Record<string, unknown>>;

/* ---------------------------------------------------------------- the guard */

/**
 * Builds the validation middleware for one route.
 *
 * Locations are validated in a fixed order — params, query, body, headers — so a
 * request with several bad fields always reports the same one first. `parseOrThrow`
 * throws on the first failure. That is deliberate: a form should show the first
 * thing the user must fix, and reporting all of them invites fixing them in the
 * wrong order.
 *
 * Query is validated with the schema's own strip/reject behaviour, so a lenient
 * schema silently drops unknown keys and a strict one rejects them. Body and params
 * are meant to be declared strict; see the file header.
 */
export function validate(schemas: ValidationSchemas): RequestHandler {
  return function validation(req: Request, _res: Response, next: NextFunction): void {
    try {
      if (schemas.params) {
        req.params = parseOrThrow(schemas.params, req.params, "URL parameters") as ParamsDictionary;
      }
      if (schemas.query) {
        // Express types `req.query` as `ParsedQs`, whose values may only be strings,
        // nested objects, or arrays of those. A schema's output is arbitrary —
        // `z.coerce.number()` produces a number — so this is the one place the
        // boundary is crossed deliberately. Handlers re-parse from the schema to
        // recover the precise type (see `ValidatedRequest`).
        const parsed: unknown = parseOrThrow(schemas.query, req.query, "query parameters");
        // `Object.defineProperty`, not `req.query = …`. Express 5 installs `query`
        // on `Request.prototype` as an accessor with a getter and **no setter**
        // (express/lib/request.js, `defineGetter`), so a plain assignment throws
        // `TypeError: Cannot set property query … which has only a getter` the moment
        // the module runs as ESM, turning every query-validated route into a 500.
        // An own data property on the instance shadows the inherited accessor, which
        // is why `configurable` on the prototype is irrelevant here. `writable` and
        // `enumerable` keep the property behaving like the plain field Express 4 had,
        // so nothing downstream notices the difference.
        // No cast on `value`: `defineProperty` accepts `any`, so the `ParsedQs`
        // narrowing a direct `req.query = parsed` would have needed is unnecessary
        // here — which is exactly why the assignment form, not this one, is the trap.
        Object.defineProperty(req, "query", {
          value: parsed,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
      if (schemas.body) req.body = parseOrThrow(schemas.body, req.body, "request body");
      if (schemas.headers) {
        // Replaced wholesale: a Zod-stripped header object must not keep entries
        // the schema did not recognise, or a handler reading it sees stale keys.
        const parsed = parseOrThrow(schemas.headers, req.headers, "request headers") as Record<string, unknown>;
        for (const key of Object.keys(req.headers)) delete (req.headers as Record<string, unknown>)[key];
        Object.assign(req.headers, parsed);
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Type helper for a handler that takes validated input.
 *
 * ```ts
 * router.get("/x", validate({ query: q }), (req, res) => handler(q.parse(req.query), res));
 * ```
 */
export type Infer<S extends ZodType> = S["_output"];

/** True when the thrown value is a Zod failure, for tests and error branches. */
export function isZodError(err: unknown): err is ZodError {
  return err instanceof ZodError;
}
