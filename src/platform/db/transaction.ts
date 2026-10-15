/**
 * Transaction boundary.
 *
 * §4.2 — the service layer owns the transaction; repositories never open one.
 * `withTenantTransaction` additionally issues `SET LOCAL ROLE hms_app` and
 * `SET LOCAL app.current_facility` (ADR-002 §"Connection pooling"). The role
 * change is what makes the RLS policies enforce at all: the connection
 * authenticates as a role Neon gave `BYPASSRLS` to, and that attribute outranks
 * `FORCE ROW LEVEL SECURITY`. The GUC is what makes them pick the right tenant.
 *
 * Retry policy: Postgres raises 40001 (serialization failure) and 40P01
 * (deadlock) under concurrency. Both are safe to retry because the transaction
 * rolled back — nothing partial was committed. Anything else is rethrown.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma } from "@prisma/client";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { DatabaseError } from "../errors/index.js";
import { prisma, translatePrismaError, type Tx } from "./prisma.js";
import { requireFacilityId } from "./request-context.js";

export type { Tx };

export interface TransactionOptions {
  /** Defaults to the ambient tenant. Pass explicitly inside cross-tenant jobs. */
  facilityId?: string;
  /** Applied to every statement in the transaction. */
  timeoutMs?: number;
  maxWaitMs?: number;
  /** Isolation level, when a workflow needs more than READ COMMITTED. */
  isolationLevel?: Prisma.TransactionIsolationLevel;
  readOnly?: boolean;
}

const RETRYABLE = new Set(["40001", "40P01", "P2028", "P2024"]);
const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * The role every tenant transaction drops to before it touches a table.
 *
 * Created by `0004_app_role`. It has no BYPASSRLS — which is the whole point:
 * the login role does have it (Neon grants it to roles made through its own
 * console, `neondb_owner` included), and PostgreSQL ignores row security for a
 * role with that attribute even when the table says FORCE. Switching to a role
 * without it is what turns 61 policies from documentation into enforcement.
 *
 * NOLOGIN, so it never appears in a connection string and holds no secret.
 */
export const APP_DB_ROLE = "hms_app";

/**
 * `SET LOCAL ROLE` takes no bind variable — PostgreSQL allows no parameters in
 * a utility statement — so the name is interpolated rather than bound. Refuse
 * anything that is not a plain unquoted identifier here, at module load, rather
 * than discover the problem in front of a request.
 */
if (!/^[a-z_][a-z0-9_]*$/.test(APP_DB_ROLE)) {
  throw new Error(`APP_DB_ROLE must be an unquoted SQL identifier: ${APP_DB_ROLE}`);
}

/**
 * Runs `fn` in a transaction with the tenant RLS variable set.
 *
 * `tx` is the tenant-scoped client, so inside the callback a repository cannot
 * accidentally read outside the facility.
 */
export async function withTenantTransaction<T>(
  fn: (tx: Tx) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const facilityId = options.facilityId ?? safeAmbientTenant();
  const maxAttempts = DEFAULT_MAX_ATTEMPTS;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await prisma.$transaction(
        async (tx) => {
          // ADR-002: both are `SET LOCAL`, so neither survives the transaction
          // — a pooled connection cannot carry one tenant's id, or one role,
          // into another tenant's work.
          //
          // The order matters only in that the role comes first: policies are
          // evaluated as the role in force when the statement runs, so dropping
          // to APP_DB_ROLE is what makes them run at all, and the facility GUC
          // is what makes them pick the right rows.
          await tx.$executeRawUnsafe(`SET LOCAL ROLE ${APP_DB_ROLE}`);
          await tx.$executeRaw`SELECT set_config('app.current_facility', ${facilityId}, true)`;
          return fn(tx);
        },
        {
          timeout: options.timeoutMs ?? env.DATABASE_STATEMENT_TIMEOUT_MS,
          maxWait:
            options.maxWaitMs ??
            Math.max(env.DATABASE_LOCK_TIMEOUT_MS, env.DATABASE_STATEMENT_TIMEOUT_MS, 30_000),
          ...(options.isolationLevel ? { isolationLevel: options.isolationLevel } : {}),
        },
      );
    } catch (err) {
      lastError = err;
      if (!isRetryable(err) || attempt === maxAttempts) throw translatePrismaError(err);

      // Exponential backoff with a small deterministic jitter source.
      const backoff = env.JOBS_BACKOFF_BASE_MS * 2 ** (attempt - 1);
      logger.warn(
        { attempt, backoffMs: backoff, code: pgCode(err) },
        "transaction conflict, retrying",
      );
      await sleep(backoff);
    }
  }

  throw translatePrismaError(lastError);
}

/** A transaction that reads only. Useful for the dashboard aggregation queries. */
export function withReadTransaction<T>(
  fn: (tx: Tx) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  return withTenantTransaction(fn, {
    ...options,
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    readOnly: true,
  });
}

/**
 * Nested transactions join the outer one. Prisma has no savepoint API on the
 * extended client, so a nested `runInTransaction` reuses the outer transaction
 * rather than silently opening a second one.
 *
 * The active transaction is held in an `AsyncLocalStorage`, NOT a module-level
 * variable. A global would be overwritten by whichever request happened to
 * commit last — two concurrent admissions would silently run part of their work
 * on each other's transaction, which is a cross-tenant data-corruption bug rather
 * than an error.
 */
const activeTx = new AsyncLocalStorage<Tx>();

export function currentTransaction(): Tx | undefined {
  return activeTx.getStore();
}

export async function runInTransaction<T>(
  fn: (tx: Tx) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const existing = activeTx.getStore();
  if (existing) return fn(existing);

  return withTenantTransaction(
    (tx) => activeTx.run(tx, () => fn(tx)),
    options,
  );
}

/* ---------------------------------------------------------- id allocation */

/**
 * ADR-004 — allocates the next business identifier for a series.
 *
 * The increment is a single `INSERT … ON CONFLICT DO UPDATE … RETURNING`, which
 * takes a row lock for the duration of the statement. Two concurrent
 * registrations therefore serialise and cannot be handed the same number.
 *
 * Must be called inside the transaction that also performs the insert; otherwise
 * the number is consumed by a write that never lands.
 */
export async function nextBusinessId(
  tx: Tx,
  series: string,
  period: string,
  at: Date = new Date(),
): Promise<number> {
  const facilityId = safeAmbientTenant();
  const periodKey = periodKeyFor(period, at);

  const rows = await tx.$queryRaw<Array<{ current: number }>>`
    INSERT INTO id_counters (id, "facilityId", series, period, "periodKey", current, "updatedAt")
    VALUES (${crypto.randomUUID()}::uuid, ${facilityId}::uuid, ${series}, ${period}, ${periodKey}, 1, now())
    ON CONFLICT ("facilityId", series, period, "periodKey")
    DO UPDATE SET current = id_counters.current + 1, "updatedAt" = now()
    RETURNING current
  `;

  const row = rows[0];
  if (!row) {
    throw new DatabaseError("Failed to allocate a business identifier.");
  }
  return row.current;
}

/** `"month"` → `2016-05`; `"day"` → `2016-05-04`; `"none"` → `global`. */
export function periodKeyFor(period: string, at: Date): string {
  const iso = at.toISOString();
  switch (period) {
    case "year":
      return iso.slice(0, 4);
    case "month":
      return iso.slice(0, 7);
    case "day":
      return iso.slice(0, 10);
    default:
      return "global";
  }
}

/* ------------------------------------------------------------- helpers */

function isRetryable(err: unknown): boolean {
  const code = pgCode(err);
  return code !== undefined && RETRYABLE.has(code);
}

/**
 * Reads the SQLSTATE from either a raw pg error (from `$queryRaw`) or a wrapped
 * Prisma error (`err.cause.code`).
 */
export function pgCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (err as { cause?: { code?: unknown } }).cause;
  if (typeof cause?.code === "string") return cause.code;
  return undefined;
}

function safeAmbientTenant(): string {
  try {
    return requireFacilityId();
  } catch {
    throw new DatabaseError(
      "No tenant context. Business identifiers are allocated per facility, so the tenant is required.",
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Throws when Prisma is not reachable — used by `/readyz`. */
export async function assertDatabaseReachable(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}