/**
 * Health, readiness, and Prometheus metrics — §5.8.
 *
 * | Endpoint | Answers | Status |
 * |---|---|---|
 * | `/healthz` | is this process alive? | always 200 |
 * | `/readyz`  | should traffic be sent here? | 200 or 503 |
 *
 * The distinction between liveness and readiness is the whole reason there are two.
 * A liveness probe that includes a database check will restart a healthy process
 * because the database is briefly unreachable, turning a dependency blip into a
 * crash loop across every replica. `/healthz` therefore does nothing but return.
 *
 * `/readyz` reports each check separately, because "not ready" with no reason is
 * not actionable: the operator needs to know whether to wait, fix storage, or roll
 * back. `fail` produces a 503; `warn` does not — storage on a read-only mount
 * still serves every clinical read, and refusing traffic would be a worse outcome
 * than a degraded attachment feature.
 */
import { access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { resolve } from "node:path";

import { Router } from "express";

import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { prisma } from "../../platform/db/prisma.js";
import { recordRoutes } from "../middleware/not-found.js";

/* ------------------------------------------------------------------ types */

export type CheckStatus = "ok" | "warn" | "fail";

export interface CheckResult {
  status: CheckStatus;
  // The `| undefined` on every optional property is load-bearing under
  // `exactOptionalPropertyTypes`: it is what lets a probe spread a possibly-absent
  // measurement into a result object without a cast.
  latencyMs?: number | undefined;
  detail?: string | undefined;
  /** Extra facts the probe learned: `applied`, `driver`, `pending`. */
  [key: string]: unknown;
}

export interface ReadinessReport {
  status: "ready" | "degraded";
  checks: Record<string, CheckResult>;
  version: string;
  uptimeSeconds: number;
}

/**
 * A probe may report one key or several.
 *
 * A named type rather than an inline union because `report` and `withTimeout` both
 * have to name it, and a union written out twice drifts.
 */
type ProbeOutcome = CheckResult | Record<string, CheckResult>;

/**
 * A readiness probe.
 *
 * May resolve to a single result or to several keyed results — `database` resolves
 * to `{ database, migrations }` because §5.8 documents them separately and an
 * operator must be able to tell "cannot connect" from "connected but not migrated".
 */
type Check = () => Promise<ProbeOutcome>;

/**
 * Distinguishes "this probe reported one key" from "this probe reported several".
 *
 * `CheckResult` carries an index signature so probes can attach extra facts, which
 * makes a bare `outcome.status === undefined` check too weak to narrow: the index
 * signature means *every* `Record<string, CheckResult>` still has a `status` key as
 * far as the type is concerned. Naming the test keeps the narrowing honest.
 */
function isCheckGroup(outcome: ProbeOutcome): outcome is Record<string, CheckResult> {
  return typeof outcome.status !== "string";
}

/* ----------------------------------------------------------------- liveness */

/**
 * Liveness. Returns 200 unconditionally.
 *
 * Must not touch the database, storage, or the job queue. The question is "is this
 * process wedged?", and everything reachable from this process can be down while
 * the process itself is perfectly healthy.
 */
export function healthRouter(): Router {
  const router = Router();
  const startedAt = Date.now();

  router.get(env.HEALTHCHECK_PATH, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      status: "ok",
      version: env.APP_VERSION,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  // Recorded with an empty prefix because these routes are mounted at the process
  // root, not under `API_BASE_PATH`. Without it `POST /healthz` answers 404 rather
  // than 405-with-`Allow`, which is a wrong answer: the path exists, and `GET` is
  // what it answers.
  recordRoutes("", router);

  return router;
}

/* ---------------------------------------------------------------- readiness */

/**
 * Readiness with an explicit probe set, for tests and for task 9.x's extras.
 *
 * `timeoutMs` is a parameter rather than a constant so the deadline can be exercised
 * without a five-second test. It defaults to the production value; nothing but a test
 * should pass anything else, and a test that did so silently would be testing its own
 * timeout rather than the one that ships.
 */
export function readinessRouter(checks: Record<string, Check>, timeoutMs = 5_000): Router {
  const startedAt = Date.now();
  const router = Router();

  router.get(env.READINESS_PATH, (_req, res) => {
    void report(checks, startedAt, timeoutMs).then(
      (built) => {
        res.setHeader("Cache-Control", "no-store");
        res.status(built.status === "ready" ? 200 : 503).json(built);
      },
      (err: unknown) => {
        logger.error({ err }, "readiness evaluation threw");
        res.status(503).json({
          status: "degraded",
          checks: { framework: { status: "fail", detail: "readiness evaluation failed" } },
          version: env.APP_VERSION,
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        });
      },
    );
  });

  return router;
}

/** The probes §5.8 documents, in order. */
const STANDARD_PROBES: Record<string, Check> = {
  database: splitDatabaseChecks,
  storage: storageCheck,
  jobQueue: jobQueueCheck,
};

/** Readiness for the running application. */
export function standardReadinessRouter(): Router {
  return readinessRouter(STANDARD_PROBES);
}

async function report(
  checks: Record<string, Check>,
  startedAt: number,
  timeoutMs: number,
): Promise<ReadinessReport> {
  const settled = await Promise.all(
    Object.entries(checks).map(async ([name, probe]) => {
      // Probes run concurrently: a 3-second database timeout must not serialise
      // behind a 3-second storage check and become a 6-second readiness response.
      const outcome = await withTimeout(probe(), timeoutMs, name);
      return [name, outcome.ok ? outcome.value : failResult(outcome.error, name)] as const;
    }),
  );

  // A probe may report several keys; flatten so the body is a flat map as §5.8
  // shows it, rather than `{ database: { database: …, migrations: … } }`.
  const flat: Record<string, CheckResult> = {};
  for (const [name, value] of settled) {
    if (isCheckGroup(value)) Object.assign(flat, value);
    else flat[name] = value;
  }

  return {
    status: Object.values(flat).some((c) => c.status === "fail") ? "degraded" : "ready",
    checks: flat,
    version: env.APP_VERSION,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
  };
}

/**
 * Races a probe against a deadline.
 *
 * Without this one hanging probe makes `/readyz` hang, and a load balancer waiting
 * on readiness holds the connection until *its* timeout — turning a slow database
 * into a pile of open sockets rather than a clean 503.
 *
 * Discriminated rather than `{ result?, error? }`: with optional properties a
 * successful call still has to be null-checked before its value can be read, and
 * `outcome.ok` says which arm you are in without that ceremony.
 */
async function withTimeout(
  promise: Promise<ProbeOutcome>,
  ms: number,
  label: string,
): Promise<{ ok: true; value: ProbeOutcome } | { ok: false; error: Error }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} check timed out after ${ms}ms`)), ms);
    });
    return { ok: true, value: await Promise.race([promise, timeout]) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * A probe that threw or timed out.
 *
 * The raw message is logged but never returned: a connection error embeds the
 * hostname and the database user, and `/readyz` is frequently unauthenticated.
 */
function failResult(error: Error, name: string): CheckResult {
  logger.warn({ check: name, err: error }, "readiness probe failed");
  const known: Record<string, string> = {
    database: "database unreachable",
    storage: "storage not writable",
    jobQueue: "job queue unreachable",
  };
  return { status: "fail", detail: known[name] ?? "check failed" };
}

/* -------------------------------------------------------- standard probes */

/**
 * The database probe's outcome, narrowed to the three states it can be in.
 *
 * A type alias rather than an interface on purpose: only aliases get an implicit
 * index signature, and without one the result is not assignable to `CheckResult`,
 * which carries one so probes can attach extra facts.
 */
type DatabaseCheck =
  | { status: "ok"; latencyMs: number; applied: number }
  | { status: "warn"; latencyMs: number; detail: string; applied?: number | undefined }
  | { status: "fail"; latencyMs: number; detail: string; applied?: number | undefined };

/**
 * Database reachable, and the schema applied.
 *
 * `_prisma_migrations` is Prisma's bookkeeping table, created by `migrate deploy`.
 * A fresh or foreign database has no such table, so a missing table is reported as
 * "not migrated" rather than as an opaque SQL error the operator cannot act on.
 */
export async function databaseCheck(): Promise<DatabaseCheck> {
  const startedAt = performance.now();

  try {
    // `to_regclass` yields NULL for a missing relation instead of raising, which
    // is what keeps "no migrations" distinguishable from "cannot connect".
    const rows = await prisma.$queryRawUnsafe<Array<{ present: boolean; applied: bigint | null }>>(
      `SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present,
              CASE WHEN to_regclass('public._prisma_migrations') IS NULL THEN NULL
                   ELSE (SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL)
              END AS applied`,
    );

    const latencyMs = Math.round(performance.now() - startedAt);
    const row = rows[0];

    if (!row?.present) return { status: "fail", latencyMs, detail: "not migrated" };
    if (row.applied === null) return { status: "warn", latencyMs, detail: "migration count unreadable" };

    const applied = Number(row.applied);
    // Connected with nothing applied is the state that produces a confusing error
    // on every single query. Connected but partial is `warn` rather than `fail`,
    // because some routes may already work and the operator needs to see the count.
    if (applied === 0) return { status: "fail", latencyMs, applied, detail: "no migrations applied" };
    return { status: "ok", latencyMs, applied };
  } catch {
    return { status: "fail", latencyMs: Math.round(performance.now() - startedAt), detail: "database unreachable" };
  }
}

/**
 * Splits one database probe into §5.8's two keys.
 *
 * When the connection itself failed, `migrations` is `warn`: `database` already
 * reports `fail`, and two failing keys for a single outage reads as two problems.
 */
export async function splitDatabaseChecks(): Promise<Record<string, CheckResult>> {
  const db = await databaseCheck();
  const unreachable = db.status === "fail" && db.detail === "database unreachable";

  let migrations: CheckResult;
  if (unreachable) {
    migrations = { status: "warn", detail: "database unreachable" };
  } else if (db.status === "ok") {
    migrations = { status: "ok", latencyMs: db.latencyMs, applied: db.applied };
  } else {
    migrations = {
      status: "fail",
      detail: db.detail,
      ...(db.applied === undefined ? {} : { applied: db.applied }),
    };
  }

  return { database: db, migrations };
}

/**
 * Storage is writable.
 *
 * `warn` rather than `fail` when the local directory is missing: uploads will fail
 * but every clinical read still works. Failing readiness would take down a system
 * that can answer nearly everything asked of it, for a missing attachment folder.
 */
export async function storageCheck(): Promise<CheckResult> {
  const startedAt = performance.now();

  if (env.STORAGE_DRIVER === "s3") {
    // The S3 driver is task 9.x. Until it exists, readiness says so rather than
    // claiming a check that was never performed.
    return {
      status: "warn",
      latencyMs: Math.round(performance.now() - startedAt),
      detail: "s3 driver not wired",
    };
  }

  const path = resolve(env.LOCAL_STORAGE_PATH);
  try {
    await access(path, fsConstants.W_OK);
    return { status: "ok", latencyMs: Math.round(performance.now() - startedAt), driver: "local" };
  } catch {
    return {
      status: "warn",
      latencyMs: Math.round(performance.now() - startedAt),
      detail: `local driver, not writable: ${path}`,
    };
  }
}

/**
 * The job queue is reachable.
 *
 * graphile-worker is Postgres-backed, so this is distinct from the database check
 * rather than a duplicate: a healthy connection to a database whose job queue is
 * backed up is a system that is up and not working. `warn` until the worker is
 * wired, for the same reason as the S3 driver.
 */
export function jobQueueCheck(): Promise<CheckResult> {
  const startedAt = performance.now();

  if (!env.JOBS_ENABLED) {
    return Promise.resolve({
      status: "ok",
      latencyMs: Math.round(performance.now() - startedAt),
      detail: "jobs disabled",
    });
  }
  return Promise.resolve({
    status: "warn",
    latencyMs: Math.round(performance.now() - startedAt),
    detail: "job worker not wired",
  });
}
