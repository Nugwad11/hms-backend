/**
 * Route-level authorisation — ADR-005 layer one.
 *
 * `authenticate` answers "who is this?"; this answers "may they do this?". The two
 * are separate because the answer to the second is per-route, and a route that
 * forgets the second is the most common way a permission system fails open.
 *
 * ```ts
 * router.get("/lab-requests", requirePermission("lab:read"), handler);
 * ```
 *
 /**
 * The middleware is a factory so the requirement is visible in the route table and
 * greppable. It reads the actor from the request context rather than taking it as
 * a parameter, so it cannot be passed a different actor than the one the rest of
 * the request will use.
 *
 * ## Why the rest parameter is `[string, ...string[]]`
 *
 * A plain `...required: string[]` makes `requireAnyPermission` *assignable* to
 * `RequestHandler`: a function taking zero required arguments and returning
 * non-`void` satisfies `(req, res, next) => void`, so `app.use(requireAnyPermission)`
 * typechecks, lints, and then hangs every request forever — it returns a handler
 * instead of calling `next`. That is the same trap documented at the top of
 * `security.ts`. The tuple rest makes the zero-argument call a compile error, and it
 * is the better contract anyway: requiring no permission grants access to everything.
 */
import type { RequestHandler } from "express";

import { satisfies } from "../../platform/auth/rbac.js";
import { MissingPermissionError } from "../../platform/auth/rbac-errors.js";
import { requireActor } from "../../platform/db/request-context.js";
import { UnauthorizedError } from "../../platform/errors/index.js";

/** At least one permission, so the factory cannot be called with none. */
type Required = [string, ...string[]];

/** Satisfies the requirement if the actor holds ANY of these permissions. */
export function requireAnyPermission(...required: Required): RequestHandler {
  return function anyPermission(_req, _res, next): void {
    const actor = optionalActor();
    if (!actor) {
      next(new UnauthorizedError("Authentication is required.", { details: { reason: "no_credentials" } }));
      return;
    }
    if (!required.some((permission) => satisfies(actor.permissions, permission))) {
      next(new MissingPermissionError(required));
      return;
    }
    next();
  };
}

/** Satisfies the requirement only if the actor holds EVERY one of these. */
export function requireAllPermissions(...required: Required): RequestHandler {
  return function allPermissions(_req, _res, next): void {
    const actor = optionalActor();
    if (!actor) {
      next(new UnauthorizedError("Authentication is required.", { details: { reason: "no_credentials" } }));
      return;
    }
    const missing = required.filter((permission) => !satisfies(actor.permissions, permission));
    if (missing.length > 0) {
      // Only the absent ones are named. Listing the ones the caller *does* hold
      // would tell an unauthorised user more than the check needs to reveal, and
      // would make the message grow with every permission a role gains.
      next(new MissingPermissionError(missing));
      return;
    }
    next();
  };
}

/** The single-permission case, which is what almost every route needs. */
export function requirePermission(permission: string): RequestHandler {
  return requireAnyPermission(permission);
}

/**
 * `requireActor` throws a bare `Error` when absent, which would surface as a 500.
 * A route guarded by permissions but mounted before `authenticate` is a wiring
 * bug, and this turns it into a 401 that names the cause.
 */
function optionalActor() {
  try {
    return requireActor();
  } catch {
    return undefined;
  }
}
