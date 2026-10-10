/**
 * Auth module — §9.1 (identity & RBAC; guide truncated at §5.9, so the wire
 * contract is inferred and recorded as an open question in BUILD_STATUS.md).
 *
 * §4.3 — a module's public interface. Only this file is imported by other layers:
 * `router.ts` mounts the router, and neither `service.ts` (decisions) nor
 * `repository.ts` (queries) is wired in above this module's own boundary.
 */
export { authRouter } from "./http/auth.router.js";