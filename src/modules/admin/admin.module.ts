/**
 * Admin module — mounting point.
 *
 * Exposes exactly two routers, because the admin domain spans two very
 * different trust levels and the mount table is where that should be visible:
 *
 *   `adminRouter()`        — `/admin/*`, authenticated, permission-guarded
 *   `invitationsRouter()`  — `/invitations/*`, public, token-guarded
 *
 * `router.ts` mounts them in the matching groups. Nothing here is imported from
 * `service.ts` or `repository.ts` by other modules (§4.3).
 */
export { adminRouter } from "./http/admin.router.js";
export { invitationsRouter } from "./http/invitations.router.js";
