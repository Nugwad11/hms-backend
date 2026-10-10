/**
 * `/healthz`, `/readyz`, and the probes behind them — §5.8.
 *
 * The distinction these endpoints exist to express is one line of behaviour: a
 * liveness probe must not touch the database, and a readiness probe must say *which*
 * dependency is wrong. Both are easy to get backwards and both are invisible in a
 * happy-path test, so the suite asserts them by reaching into the prisma mock and
 * proving no query was issued.
 *
 * The database probe is mocked rather than run. There is no Neon credentials in the
 * environment, and a test that needed a live database would either be skipped
 * permanently or fail for reasons unrelated to the code it claims to cover.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import express, { type Express } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { env } from "../../config/env.js";
import {
  databaseCheck,
  healthRouter,
  jobQueueCheck,
  readinessRouter,
  splitDatabaseChecks,
  standardReadinessRouter,
  storageCheck,
  type CheckResult,
} from "./health.js";
import { notFoundHandler } from "../middleware/not-found.js";
import { errorHandler } from "../middleware/error-handler.js";
import { body, problem } from "../../test-support/http.js";
import type * as PrismaModule from "../../platform/db/prisma.js";

const { queryRaw } = vi.hoisted(() => ({ queryRaw: vi.fn() }));
// `importOriginal` so `translatePrismaError` stays real: the error handler calls it on
// every failure, and a mock that omitted it turned each 4xx into an unhandled
// `undefined is not a function` — a 500 that looked like a routing bug.
//
// The module's shape comes from a type-only namespace import rather than an inline
// `typeof import(…)`: eslint's `consistent-type-imports` forbids the inline form, and
// a type-only import is erased at compile time, so it cannot defeat the mock.
vi.mock("../../platform/db/prisma.js", async (importOriginal) => ({
  ...(await importOriginal<typeof PrismaModule>()),
  prisma: { $queryRawUnsafe: queryRaw },
}));

/** One row of the probe's `SELECT to_regclass(...)` result. */
interface ProbeRow {
  present: boolean;
  applied: bigint | null;
}

/** Makes the next probe return `rows`. */
function databaseResponds(rows: ProbeRow[]): void {
  queryRaw.mockResolvedValueOnce(rows);
}

/** Makes the next probe fail the way an unreachable database does. */
function databaseUnreachable(): void {
  queryRaw.mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.1:5432"));
}

beforeEach(() => {
  queryRaw.mockReset();
});

/* ---------------------------------------------------------------- liveness */

function livenessApp(): Express {
  const app = express();
  app.use(healthRouter());
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe("/healthz", () => {
  it("answers 200 with the version and an uptime", async () => {
    const response = await request(livenessApp()).get(env.HEALTHCHECK_PATH);
    expect(response.status).toBe(200);
    expect(body<{ status: string; version: string; uptimeSeconds: number }>(response)).toEqual({
      status: "ok",
      version: env.APP_VERSION,
      uptimeSeconds: expect.any(Number),
    });
  });

  it("never touches the database", async () => {
    // The whole reason there are two endpoints. A liveness probe that queries the
    // database restarts every healthy replica whenever the database is briefly down.
    await request(livenessApp()).get(env.HEALTHCHECK_PATH);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("is not cacheable", async () => {
    // A cached 200 tells the orchestrator the process is alive after it has stopped.
    const response = await request(livenessApp()).get(env.HEALTHCHECK_PATH);
    expect(response.headers["cache-control"]).toContain("no-store");
  });

  it("answers 405 with `Allow: GET` for another verb", async () => {
    // `healthRouter` records its own routes with an empty prefix precisely so this is a
    // 405 rather than a 404: the path exists, and GET is what it answers.
    const response = await request(livenessApp()).post(env.HEALTHCHECK_PATH);
    expect(response.status).toBe(405);
    expect(response.headers.allow).toBe("GET");
    expect(problem(response).code).toBe("method_not_allowed");
  });
});

/* --------------------------------------------------------- database probe */

describe("databaseCheck", () => {
  it("reports `ok` with the applied migration count", async () => {
    databaseResponds([{ present: true, applied: BigInt(3) }]);
    const result = await databaseCheck();
    expect(result).toMatchObject({ status: "ok", applied: 3 });
    expect(result.latencyMs).toEqual(expect.any(Number));
  });

  it("converts the `bigint` count Prisma returns into a number", async () => {
    // Postgres `COUNT(*)` comes back as `bigint`, which serialises to nothing in JSON.
    // A `BigInt` left in the body would make `/readyz` itself throw.
    databaseResponds([{ present: true, applied: BigInt(12) }]);
    expect((await databaseCheck()).applied).toBe(12);
  });

  it("reports `fail: not migrated` when the bookkeeping table is absent", async () => {
    // A fresh or foreign database has no `_prisma_migrations`. Saying "cannot connect"
    // here sends the operator to look at the network for a database problem.
    databaseResponds([{ present: false, applied: null }]);
    expect(await databaseCheck()).toMatchObject({ status: "fail", detail: "not migrated" });
  });

  it("reports `fail` for an empty result set, treating it as not migrated", async () => {
    databaseResponds([]);
    expect(await databaseCheck()).toMatchObject({ status: "fail", detail: "not migrated" });
  });

  it("reports `fail` with the count when the database is reachable but empty", async () => {
    // Connected with nothing applied is the state that produces a confusing error on
    // every single query. The count is included so the operator can see how far behind
    // the deployment is without opening the database.
    databaseResponds([{ present: true, applied: BigInt(0) }]);
    expect(await databaseCheck()).toMatchObject({
      status: "fail",
      applied: 0,
      detail: "no migrations applied",
    });
  });

  it("reports `warn` when the table exists but the count cannot be read", async () => {
    databaseResponds([{ present: true, applied: null }]);
    expect(await databaseCheck()).toMatchObject({ status: "warn", detail: "migration count unreadable" });
  });

  it("reports `database unreachable` when the query throws", async () => {
    databaseUnreachable();
    expect(await databaseCheck()).toMatchObject({ status: "fail", detail: "database unreachable" });
  });

  it("never returns the driver's message, which embeds the hostname and db user", async () => {
    // `/readyz` is frequently unauthenticated.
    databaseUnreachable();
    expect(JSON.stringify(await databaseCheck())).not.toContain("10.0.0.1");
  });
});

/* ------------------------------------------------- database probe, split in two */

describe("splitDatabaseChecks", () => {
  it("reports the same latency on both keys when healthy", async () => {
    databaseResponds([{ present: true, applied: BigInt(3) }]);
    const checks = await splitDatabaseChecks();
    expect(checks["database"]).toMatchObject({ status: "ok", applied: 3 });
    // A second round trip would produce two different numbers for one fact.
    expect(checks["migrations"]?.latencyMs).toBe(checks["database"]?.latencyMs);
  });

  it("marks migrations `warn` when the database itself is unreachable", async () => {
    // One outage, one failing key. Two failing keys for a single cause reads as two
    // problems and sends the operator to two places.
    databaseUnreachable();
    const checks = await splitDatabaseChecks();
    expect(checks["database"]).toMatchObject({ status: "fail", detail: "database unreachable" });
    expect(checks["migrations"]).toMatchObject({ status: "warn", detail: "database unreachable" });
  });

  it("marks migrations `fail` when the database is reachable but unmigrated", async () => {
    databaseResponds([{ present: false, applied: null }]);
    const checks = await splitDatabaseChecks();
    expect(checks["database"]?.status).toBe("fail");
    expect(checks["migrations"]?.status).toBe("fail");
  });

  it("does not invent an `applied` key the probe never produced", async () => {
    databaseResponds([{ present: false, applied: null }]);
    const checks = await splitDatabaseChecks();
    expect(checks["migrations"]).not.toHaveProperty("applied");
  });

  it("uses one query, not two", async () => {
    databaseResponds([{ present: true, applied: BigInt(3) }]);
    await splitDatabaseChecks();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});

/* ---------------------------------------------------------- other probes */

describe("storageCheck", () => {
  const original = env.LOCAL_STORAGE_PATH;
  afterEach(() => {
    env.LOCAL_STORAGE_PATH = original;
  });

  it("reports `ok` for a writable directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hms-storage-"));
    try {
      env.LOCAL_STORAGE_PATH = dir;
      expect(await storageCheck()).toMatchObject({ status: "ok", driver: "local" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports `warn`, not `fail`, for a missing directory", async () => {
    // Uploads fail; every clinical read still works. Failing readiness would take down
    // a system that can answer nearly everything asked of it.
    env.LOCAL_STORAGE_PATH = join(tmpdir(), "hms-does-not-exist-9f2c");
    const result = await storageCheck();
    expect(result.status).toBe("warn");
    expect(result.detail).toContain("not writable");
  });

  it("reports `warn` for the s3 driver while it is unwired", async () => {
    const driver = env.STORAGE_DRIVER;
    try {
      env.STORAGE_DRIVER = "s3";
      expect(await storageCheck()).toMatchObject({ status: "warn", detail: "s3 driver not wired" });
    } finally {
      env.STORAGE_DRIVER = driver;
    }
  });
});

describe("jobQueueCheck", () => {
  it("reports `ok` with an explanation when jobs are disabled", async () => {
    const enabled = env.JOBS_ENABLED;
    try {
      env.JOBS_ENABLED = false;
      expect(await jobQueueCheck()).toMatchObject({ status: "ok", detail: "jobs disabled" });
    } finally {
      env.JOBS_ENABLED = enabled;
    }
  });

  it("reports `warn` while the worker is unwired", async () => {
    // Up but not working is a distinct state from down, and `warn` keeps a database
    // whose queue is backed up from being pulled out of rotation entirely.
    expect(await jobQueueCheck()).toMatchObject({ status: "warn", detail: "job worker not wired" });
  });
});

/* -------------------------------------------------------------- readiness */

function readinessApp(checks: Record<string, () => Promise<CheckResult | Record<string, CheckResult>>>): Express {
  const app = express();
  app.use(readinessRouter(checks));
  return app;
}

const ok = (): Promise<CheckResult> => Promise.resolve({ status: "ok", latencyMs: 1 });
const failed = (): Promise<CheckResult> => Promise.resolve({ status: "fail", detail: "down" });
const warned = (): Promise<CheckResult> => Promise.resolve({ status: "warn", detail: "degraded" });

describe("/readyz", () => {
  it("answers 200 and `ready` when every check passes", async () => {
    const response = await request(readinessApp({ database: ok })).get(env.READINESS_PATH);
    expect(response.status).toBe(200);
    expect(body<{ status: string }>(response).status).toBe("ready");
  });

  it("answers 503 and `degraded` when a check fails", async () => {
    const response = await request(readinessApp({ database: failed })).get(env.READINESS_PATH);
    expect(response.status).toBe(503);
    expect(body<{ status: string }>(response).status).toBe("degraded");
  });

  it("answers 200 when a check only warns", async () => {
    // "Not ready" with no reason is not actionable. A degraded storage mount still
    // serves every clinical read, and refusing traffic would be the worse outcome.
    const response = await request(readinessApp({ storage: warned })).get(env.READINESS_PATH);
    expect(response.status).toBe(200);
  });

  it("names each check separately", async () => {
    const response = await request(readinessApp({ database: failed, storage: ok })).get(env.READINESS_PATH);
    const checks = body<{ checks: Record<string, CheckResult> }>(response).checks;
    expect(checks["database"]?.status).toBe("fail");
    expect(checks["storage"]?.status).toBe("ok");
  });

  it("flattens a probe that reports several keys", async () => {
    // §5.8 documents `database` and `migrations` as siblings. Nesting them would give a
    // client `checks.database.database`, which no caller would guess.
    const group = (): Promise<Record<string, CheckResult>> =>
      Promise.resolve({ database: { status: "ok" }, migrations: { status: "ok" } });
    const response = await request(readinessApp({ database: group })).get(env.READINESS_PATH);
    const checks = body<{ checks: Record<string, CheckResult> }>(response).checks;
    expect(Object.keys(checks).sort()).toEqual(["database", "migrations"]);
    expect(checks["database"]).not.toHaveProperty("database");
  });

  it("turns a probe that threw into a failed check with a known detail", async () => {
    // The raw message is logged, never returned: a connection error embeds the
    // hostname and the database user, and `/readyz` is often unauthenticated.
    const response = await request(
      readinessApp({
        database: () => Promise.reject(new Error("connect ECONNREFUSED db.internal:5432 as user app_rw")),
      }),
    ).get(env.READINESS_PATH);
    const checks = body<{ checks: Record<string, CheckResult> }>(response).checks;
    expect(checks["database"]).toMatchObject({ status: "fail", detail: "database unreachable" });
    expect(JSON.stringify(checks)).not.toContain("db.internal");
  });

  it("answers 503 rather than hanging when a probe never settles", async () => {
    // A load balancer waiting on readiness holds the connection until its own timeout,
    // so a hanging probe turns a slow database into a pile of open sockets. Real
    // timers, not fake ones: supertest needs a real socket, and a fake clock starves
    // the event loop that would write the response.
    const app = express();
    app.use(readinessRouter({ database: () => new Promise<CheckResult>(() => {}) }, 50));
    const started = Date.now();
    const response = await request(app).get(env.READINESS_PATH);
    expect(response.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(2_000);
    // The detail is the check's known cause rather than the timeout text: `failResult`
    // never returns a driver's message, and a timeout from an unreachable host is
    // reported the same way as a refused connection. The precise cause is logged.
    expect(body<{ checks: Record<string, CheckResult> }>(response).checks["database"]).toMatchObject({
      status: "fail",
      detail: "database unreachable",
    });
  });

  it("runs probes concurrently, so they do not serialise into the timeout budget", async () => {
    const started = Date.now();
    const slow = (): Promise<CheckResult> =>
      new Promise((resolve) => {
        setTimeout(() => resolve({ status: "ok" }), 200);
      });
    await request(readinessApp({ database: slow, storage: slow, jobQueue: slow })).get(env.READINESS_PATH);
    // Sequential execution would need ~600ms and sit uncomfortably inside the 5s budget
    // as checks are added.
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("reports the version and uptime, so a dashboard can attribute a blip", async () => {
    const response = await request(readinessApp({ database: ok })).get(env.READINESS_PATH);
    const report = body<{ version: string; uptimeSeconds: number }>(response);
    expect(report.version).toBe(env.APP_VERSION);
    expect(report.uptimeSeconds).toEqual(expect.any(Number));
  });

  it("is not cacheable", async () => {
    const response = await request(readinessApp({ database: ok })).get(env.READINESS_PATH);
    expect(response.headers["cache-control"]).toContain("no-store");
  });
});

describe("standardReadinessRouter", () => {
  it("reports the three checks §5.8 documents", async () => {
    databaseResponds([{ present: true, applied: BigInt(3) }]);
    const app = express();
    app.use(standardReadinessRouter());
    const response = await request(app).get(env.READINESS_PATH);
    const checks = body<{ checks: Record<string, CheckResult> }>(response).checks;
    expect(Object.keys(checks).sort()).toEqual(["database", "jobQueue", "migrations", "storage"]);
  });

  it("reports `fail` for the database when it is unreachable", async () => {
    databaseUnreachable();
    const app = express();
    app.use(standardReadinessRouter());
    const response = await request(app).get(env.READINESS_PATH);
    expect(response.status).toBe(503);
    const checks = body<{ checks: Record<string, CheckResult> }>(response).checks;
    expect(checks["database"]?.detail).toBe("database unreachable");
    expect(checks["migrations"]?.status).toBe("warn");
  });
});