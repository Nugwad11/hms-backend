/**
 * Request-scoped context — ADR-002 layer 1.
 *
 * An `AsyncLocalStorage` store carries the tenant and the actor for the lifetime
 * of a request. The Prisma client extension reads it on every query and injects
 * `facilityId`, so a forgotten `where` clause cannot leak another hospital's
 * data. This is the mechanism that makes tenancy impossible to forget rather than
 * merely discouraged.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** The authenticated staff member behind a request, once resolved. */
export interface Actor {
  userId: string;
  email: string;
  displayName: string;
  facilityId: string;
  /** Permission strings resolved from the user's role bindings. */
  permissions: ReadonlySet<string>;
  sessionId: string;
  /** True when the request was authenticated by break-glass override. */
  emergencyOverride?: boolean;
}

export interface RequestContext {
  requestId: string;
  startedAt: number;
  /** Present for authenticated requests. */
  actor?: Actor | undefined;
  /** Facility selected for this request; also in `actor`, kept here so an
   *  unauthenticated request (health check, public booking) can still be scoped. */
  facilityId?: string | undefined;
  /** Populated by the error handler for Sentry-style grouping. */
  tags?: Record<string, string> | undefined;
}

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Runs `fn` with `context` installed. Everything awaited inside `fn` — including
 * Prisma calls and graphile-worker enqueues — sees this context.
 */
export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** The current context, or `undefined` outside a request. */
export function getContext(): RequestContext | undefined {
  return storage.getStore();
}

/** The current context. Throws when called outside a request — always a bug. */
export function requireContext(): RequestContext {
  const context = storage.getStore();
  if (!context) {
    throw new Error(
      "No request context is active. Query helpers must be called inside runWithContext().",
    );
  }
  return context;
}

/**
 * The current tenant. ADR-002 layer 2: repositories call this and throw rather
 * than executing a query unscoped.
 */
export function requireFacilityId(): string {
  const facilityId = storage.getStore()?.actor?.facilityId ?? storage.getStore()?.facilityId;
  if (!facilityId) {
    throw new Error("No tenant context is active. Refusing to run an unscoped query.");
  }
  return facilityId;
}

export function requireActor(): Actor {
  const actor = storage.getStore()?.actor;
  if (!actor) {
    throw new Error("No actor is attached to the request context.");
  }
  return actor;
}

/* --------------------------------------------------- mutable request scope */

/**
 * Express middleware that opens the ALS scope for the request. Mutating helpers
 * here write into the live store, which is how `authenticate` attaches an actor
 * after the context already exists.
 */
export function updateContext(patch: Partial<RequestContext>): void {
  const current = storage.getStore();
  if (current) Object.assign(current, patch);
}

export function setActor(actor: Actor): void {
  const current = storage.getStore();
  if (current) {
    current.actor = actor;
    current.facilityId = actor.facilityId;
  }
}

export function setFacilityId(facilityId: string): void {
  const current = storage.getStore();
  if (current) current.facilityId = facilityId;
}

/* --------------------------------------------------------- authorisation */

/** ADR-005 — permission strings are `<module>:<action>`. */
export function can(actor: Actor | undefined, permission: string): boolean {
  return actor?.permissions.has(permission) ?? false;
}

export function canAny(actor: Actor | undefined, ...permissions: string[]): boolean {
  return permissions.some((p) => can(actor, p));
}

export function canAll(actor: Actor | undefined, ...permissions: string[]): boolean {
  return permissions.every((p) => can(actor, p));
}

/** Permission strings the actor holds, sorted — for `GET /auth/me`. */
export function permissionsOf(actor: Actor): string[] {
  return [...actor.permissions].sort();
}