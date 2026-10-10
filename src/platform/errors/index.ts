/**
 * Error hierarchy.
 *
 * Every error crossing the HTTP boundary is an `AppError`, which carries enough
 * structure to render an RFC 9457 `application/problem+json` body without the
 * error handler knowing anything about any specific module.
 *
 * Two invariants:
 *  - `message` is always safe to show a user. Never put a stack trace, SQL, or a
 *    secret in it.
 *  - `details` is a field-keyed map the frontend can bind straight to form inputs.
 */
import { ZodError, type ZodType } from "zod";

export interface FieldIssue {
  /** Dotted path to the offending input, e.g. `lines.0.strength`. */
  field: string;
  message: string;
  code?: string;
}

export type ErrorDetail = Record<string, string | number | boolean | null>;

export interface AppErrorOptions {
  details?: ErrorDetail;
  issues?: FieldIssue[];
  cause?: unknown;
  /** Overrides the reported HTTP status when a subclass needs a range. */
  status?: number;
  /** Stable machine code. Defaults to the class name. */
  code?: string;
  /** Set false for errors that should not be reported to Sentry. */
  reportable?: boolean;
}

/** Base class for every deliberate, user-visible failure. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: ErrorDetail | undefined;
  readonly issues: FieldIssue[] | undefined;
  readonly reportable: boolean;
  override readonly cause: unknown;

  constructor(message: string, status: number, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = new.target.name;
    this.status = options.status ?? status;
    this.code = options.code ?? new.target.name;
    this.details = options.details;
    this.issues = options.issues;
    this.reportable = options.reportable ?? this.status >= 500;
    // Re-assigned here rather than left to the `super(…, { cause })` above: with
    // `useDefineForClassFields`, the `cause` field declaration runs *after*
    // `super()` returns and resets the native property to `undefined`. Without this
    // line every `AppError.cause` would be `undefined` and the original throwable
    // would be lost from the log — which is the whole reason it is kept.
    this.cause = options.cause;
    Error.captureStackTrace?.(this, new.target);
  }

  /** True for 4xx — the client did something wrong, so it is not our fault. */
  get isClientError(): boolean {
    return this.status >= 400 && this.status < 500;
  }

  toJSON(): Record<string, unknown> {
    return {
      type: `https://meridian.health/problems/${this.code.toLowerCase()}`,
      title: this.code,
      status: this.status,
      detail: this.message,
      ...(this.details ? { errors: this.details } : {}),
      ...(this.issues ? { issues: this.issues } : {}),
    };
  }
}

/* ------------------------------------------------------------ 400 family */

export class ValidationError extends AppError {
  constructor(
    message = "The request did not pass validation.",
    options: AppErrorOptions = {},
  ) {
    super(message, 422, { code: "validation_failed", reportable: false, ...options });
  }
}

export class BadRequestError extends AppError {
  constructor(message = "Malformed request.", options: AppErrorOptions = {}) {
    super(message, 400, { code: "bad_request", reportable: false, ...options });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Authentication is required.", options: AppErrorOptions = {}) {
    super(message, 401, { code: "unauthorized", reportable: false, ...options });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have permission to perform this action.", options: AppErrorOptions = {}) {
    super(message, 403, { code: "forbidden", reportable: false, ...options });
  }
}

export class NotFoundError extends AppError {
  constructor(resource = "Resource", id?: string, options: AppErrorOptions = {}) {
    super(id ? `${resource} '${id}' was not found.` : `${resource} was not found.`, 404, {
      code: "not_found",
      reportable: false,
      ...options,
    });
  }
}

export class ConflictError extends AppError {
  constructor(message = "The request conflicts with the current state.", options: AppErrorOptions = {}) {
    super(message, 409, { code: "conflict", reportable: false, ...options });
  }
}

/** Business-rule violation that is not the caller's fault and not a 404. */
export class UnprocessableError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, 422, { code: "unprocessable", reportable: false, ...options });
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = "The request body exceeds the permitted size.", options: AppErrorOptions = {}) {
    super(message, 413, { code: "payload_too_large", reportable: false, ...options });
  }
}

/** Login throttle, patient-ID lookup throttle. */
export class RateLimitError extends AppError {
  constructor(message = "Too many requests. Try again later.", options: AppErrorOptions = {}) {
    super(message, 429, { code: "rate_limited", reportable: false, ...options });
  }
}

/* ------------------------------------------------------------ 500 family */

export class InternalError extends AppError {
  constructor(message = "An unexpected error occurred.", options: AppErrorOptions = {}) {
    // The real message is kept for the log; `message` is what the client sees.
    super(message, 500, { code: "internal_error", reportable: true, ...options });
  }
}

/** The database rejected a write — constraint, RLS policy, or deadlock. */
export class DatabaseError extends AppError {
  constructor(message = "The database rejected the operation.", options: AppErrorOptions = {}) {
    super(message, 500, { code: "database_error", reportable: true, ...options });
  }
}

/**
 * Thrown by repositories when no tenant context is active (ADR-002 layer 2).
 * This should be impossible; if it fires, a code path bypassed middleware.
 */
export class TenantContextMissingError extends AppError {
  constructor(detail = "This query requires an active tenant context.") {
    super(detail, 500, { code: "tenant_context_missing", reportable: true });
  }
}

/* ------------------------------------------------------- Zod integration */

/** Flattens a Zod error into the field-keyed shape the frontend binds to. */
export function zodIssues(error: ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "(root)",
    message: issue.message,
    ...(issue.code !== undefined ? { code: issue.code } : {}),
  }));
}

/**
 * Parses `input` against `schema`, converting a Zod failure into a
 * `ValidationError` carrying per-field issues. This is the one place Zod
 * failure becomes an HTTP concern.
 */
export function parseOrThrow<T extends ZodType>(schema: T, input: unknown, label = "request"): T["_output"] {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = zodIssues(result.error);
    throw new ValidationError(`Invalid ${label}.`, {
      issues,
      details: Object.fromEntries(issues.map((i) => [i.field, i.message])),
    });
  }
  return result.data;
}

/* ------------------------------------------------------------ narrowing */

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

/**
 * Converts anything thrown into an AppError. Unknown throwables become a
 * generic `InternalError` so an internal message can never leak to a client.
 */
export function toAppError(err: unknown): AppError {
  if (isAppError(err)) return err;
  if (err instanceof ZodError) {
    const issues = zodIssues(err);
    return new ValidationError("Invalid request.", {
      issues,
      details: Object.fromEntries(issues.map((i) => [i.field, i.message])),
      cause: err,
    });
  }
  return new InternalError("An unexpected error occurred.", { cause: err });
}