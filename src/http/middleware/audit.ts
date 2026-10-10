/**
 * Audit context — what the middleware above knows that `audit/writer.ts` needs.
 *
 * `audit/writer.ts` hashes and stores an audit row. It deliberately does NOT read
 * the request: an audit record assembled by a service that a developer edited is an
 * audit record whose *provenance* was edited too. So the four things that describe
 * WHO and FROM-WHERE a change came from are captured here, once, in one place, and
 * handed to the writer.
 *
 * This middleware does not write anything. A read has no audit row. A write gets
 * its row from inside the transaction that performed it (see `withTenantTransaction`),
 * so an audited change and the change it describes cannot diverge.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";

import { getContext } from "../../platform/db/request-context.js";

/** Everything about a request that belongs in an audit row's context block. */
export interface AuditContext {
  ipAddress: string | undefined;
  userAgent: string | undefined;
  requestId: string | undefined;
  facilityId: string | undefined;
  userId: string | undefined;
}

/**
 * Captures the request's provenance onto the request context.
 *
 * Mounted immediately after `requestContext` and before `authenticate`, so the
 * actor fields are filled in by the time `attachOutcome` reads them.
 *
 * ## Client IP
 *
 * `req.ip` is only trustworthy because `trust proxy` is set to an exact hop count
 * in `security.ts`. With `trust proxy` unset it is the socket address — correct for
 * a direct connection and the proxy's address otherwise, which would put one
 * address in every audit row in the building.
 *
 * IPv4-mapped IPv6 (`::ffff:10.0.0.1`) is normalised, because a dual-stack socket
 * reports the client as IPv4 and a reverse proxy reports it as IPv6, and those
 * must not be two different "users" for lockout and anomaly purposes.
 */
export const auditContext: RequestHandler = function captureAuditContext(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const context = getContext();
  if (context) {
    context.tags = {
      ...context.tags,
      ...(req.ip === undefined ? {} : { ip: normaliseIp(req.ip) }),
      ...(req.get("user-agent") === undefined ? {} : { ua: req.get("user-agent") ?? "" }),
    };
  }
  next();
};

/** Strips an IPv4-mapped IPv6 prefix so one client has one recorded address. */
export function normaliseIp(ip: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  return mapped?.[1] ?? ip;
}

/** Reads the provenance back out, for `audit/writer.ts`. */
export function currentAuditContext(): AuditContext {
  const context = getContext();
  return {
    ipAddress: context?.tags?.["ip"],
    userAgent: context?.tags?.["ua"],
    requestId: context?.requestId,
    facilityId: context?.facilityId ?? context?.actor?.facilityId,
    userId: context?.actor?.userId,
  };
}
