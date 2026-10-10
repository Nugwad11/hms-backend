/**
 * Thrown when a permission check fails.
 *
 * Lives in its own file so `rbac.ts` stays importable by pure domain tests
 * without dragging in the full error module (ADR-011 spirit: keep
 * authorisation rules testable without a framework).
 */
import { ForbiddenError } from "../errors/index.js";

export class MissingPermissionError extends ForbiddenError {
  constructor(required: string | string[]) {
    const list = Array.isArray(required) ? required : [required];
    super("You do not have permission to perform this action.", {
      details: { required: list.join(" | ") },
    });
  }
}