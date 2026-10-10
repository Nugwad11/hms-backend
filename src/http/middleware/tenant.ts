/**
 * Tenant resolution — ADR-002 layer 1.
 *
 * The Prisma extension and the RLS policies both read the facility from the
 * request context. This middleware is what puts it there. Three pieces:
 *
 *   `selectFacility`  — resolves and installs a facility for a route that is not
 *                       authenticated (health probes, public booking). Confined to
 *                       a small allow-list of facilities, because accepting an
 *                       arbitrary facility id from an anonymous caller is a way to
 *                       read another hospital's public availability.
 *   `requireTenant`   — asserts a tenant is active. Mounted on every authenticated
 *                       router, because `authenticate` already installs one; this
 *                       turns a wiring mistake into a loud 500 instead of an
 *                       unscoped query.
 *   `assertMembership`— checks the actor actually belongs to the facility, for the
 *                       cross-facility paths (admin switching, group reporting).
 *
 * The access token pins `fac`. A user who works at two hospitals holds a separate
 * token per facility, which is what makes `fac` trustworthy without a second
 * lookup on every request.
 */
import type { Request, RequestHandler } from "express";

import { env } from "../../config/env.js";
import { prisma } from "../../platform/db/prisma.js";
import { getContext, setFacilityId } from "../../platform/db/request-context.js";
import { BadRequestError, ForbiddenError, TenantContextMissingError } from "../../platform/errors/index.js";

/** UUID, the only shape `facility.id` ever takes. Checked before it reaches SQL. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const FACILITY_HEADER = "x-facility-id";

function readRequestedFacility(req: Request): string | undefined {
  const fromHeader = req.get(FACILITY_HEADER);
  if (fromHeader !== undefined && fromHeader !== "") return fromHeader;
  const fromQuery = req.query["facility"];
  return typeof fromQuery === "string" && fromQuery !== "" ? fromQuery : undefined;
}

/**
 * The facilities an unauthenticated caller may address.
 *
 * Derived from configuration rather than hard-coded, so a deployment with one
 * hospital does not need a code change and a deployment with several must list
 * them explicitly. Anything not listed is refused even if the id is valid.
 */
function permittedPublicFacilities(): readonly string[] {
  return env.PUBLIC_FACILITY_IDS;
}

/**
 * Installs a facility for an unauthenticated route.
 *
 * When the caller names none, `PUBLIC_FACILITY_IDS[0]` is used. That is a
 * deliberate single-tenant convenience: it is what lets the booking page work
 * before anyone signs in, and it is wrong the moment a deployment hosts two
 * hospitals — which is why the list is explicit config rather than a guess.
 */
export const selectFacility: RequestHandler = function facility(req, _res, next): void {
  try {
    resolvePublicFacility(req);
    next();
  } catch (err) {
    next(err);
  }
};

/**
 * Installs a public facility from the request's own inputs.
 *
 * Synchronous because it is — there is no lookup: the allow-list is configuration
 * and the request's answer is already in hand. Exported so a non-HTTP entry point
 * (a public webhook, a script) resolves the same facility the same way.
 */
export function resolvePublicFacility(req: Request): void {
  const permitted = permittedPublicFacilities();
  const requested = readRequestedFacility(req);

  if (requested !== undefined) {
    if (!UUID.test(requested)) {
      throw new BadRequestError(`'${FACILITY_HEADER}' is not a valid facility identifier.`, {
        details: { [FACILITY_HEADER]: "must be a UUID" },
      });
    }
    if (!permitted.includes(requested)) {
      // 403, not 404: the id is well-formed, this deployment just does not serve
      // it anonymously. Revealing that it exists elsewhere would be an information
      // leak about a competitor's tenant topology.
      throw new ForbiddenError("This facility is not available on this endpoint.", {
        details: { [FACILITY_HEADER]: "not a publicly selectable facility" },
      });
    }
    setFacilityId(requested);
    return;
  }

  const fallback = permitted[0];
  if (fallback === undefined) {
    throw new TenantContextMissingError(
      "No facility is configured. Set PUBLIC_FACILITY_IDS before starting the service.",
    );
  }
  setFacilityId(fallback);
}

/**
 * Asserts an active tenant. Mount after `authenticate` on every authenticated
 * router.
 */
export const requireTenant: RequestHandler = function requireTenantMiddleware(_req, _res, next): void {
  const context = getContext();
  if (context?.actor?.facilityId === undefined && context?.facilityId === undefined) {
    next(
      new TenantContextMissingError(
        "This route requires an active facility. Mount `authenticate` or `selectFacility` before it.",
      ),
    );
    return;
  }
  next();
};

/**
 * Asserts the authenticated user is a member of `facilityId`.
 *
 * Only needed where a request may name a facility other than the token's. It is
 * an indexed lookup on `user_facilities (userId, facilityId)`, and the result is
 * the same check RLS would make — stated here so the 403 is precise rather than
 * surfacing as a confusing empty result set.
 */
export async function assertMembership(userId: string, facilityId: string): Promise<void> {
  const membership = await prisma.userFacility.findUnique({
    where: { userId_facilityId: { userId, facilityId } },
    select: { active: true },
  });
  if (!membership) {
    throw new ForbiddenError("You are not a member of this facility.");
  }
  if (!membership.active) {
    throw new ForbiddenError("Your access to this facility has been deactivated.");
  }
}
