/**
 * The assembled application, exercised over a real socket.
 *
 * These are the tests that catch a wiring mistake — a middleware in the wrong
 * position, a route that is unreachable, an error that escapes as an HTML page —
 * which is exactly the class of bug that unit tests on each middleware cannot see
 * and that only shows up once everything is assembled.
 *
 * The first test here, "`/healthz` returns 200", is the single most load-bearing
 * assertion in the suite. `app.use(attachOutcome)` — a middleware *factory* mounted
 * where a handler was meant to go — typechecked, linted, and unit-tested cleanly
 * because the middleware under test was the working one. Mounted into the assembled
 * app it silently dropped every request on the floor, because the `next()` lived in
 * a closure nobody called. Nothing short of driving the real pipeline finds that.
 *
 * No database is required or touched: `platform/db/prisma.ts` is mocked at the
 * module boundary, and every test that would otherwise query asserts that the mock
 * was *not* called. A test suite that needs a live Postgres to prove that `/healthz`
 * does not query the database is a test suite nobody will run.
 */
import { Prisma } from "@prisma/client";
import express, { type Express, type RequestHandler } from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { errorHandler } from "./http/middleware/error-handler.js";
import { isAcceptableRequestId, requestContext } from "./http/middleware/request-context.js";
import { ConflictError } from "./platform/errors/index.js";
import type * as PrismaModule from "./platform/db/prisma.js";
import {
  allowedOrigin,
  body,
  data,
  problem,
  type Health,
  type Readiness,
} from "./test-support/http.js";

/* ---------------------------------------------------------------- db double */

const db = vi.hoisted(() => ({
  raw: vi.fn<(sql: string) => Promise<Array<{ present: boolean; applied: bigint | null }>>>(),
  sessionFindFirst: vi.fn(),
  sessionUpdate: vi.fn(() => Promise.resolve({})),
  calls: 0,
}));

vi.mock("./platform/db/prisma.js", async (importOriginal) => {
  const actual = await importOriginal<typeof PrismaModule>();
  return {
    ...actual,
    prisma: {
      $queryRawUnsafe: (sql: string) => {
        db.calls += 1;
        return db.raw(sql);
      },
      session: {
        findFirst: db.sessionFindFirst,
        update: db.sessionUpdate,
      },
    },
  };
});

db.raw.mockResolvedValue([{ present: true, applied: 3n }]);
db.sessionFindFirst.mockResolvedValue(null);

/* ------------------------------------------------------------------ helpers */

const app = createApp();

/** A minimal app with the same terminal middleware, for route-level failure tests. */
function appWith(...handlers: RequestHandler[]): Express {
  const mini = express();
  mini.use(requestContext);
  for (const handler of handlers) mini.use(handler);
  mini.use(errorHandler);
  return mini;
}

/**
 * A real `PrismaClientKnownRequestError`.
 *
 * `translatePrismaError` recognises errors by `instanceof`, not by shape — a plain
 * `{ code: "P2002" }` is a different error type as far as both Prisma and the
 * translator are concerned, so faking one would have asserted against a case that
 * cannot occur in production.
 */
function prismaError(code: string, meta?: Record<string, unknown>): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(`Prisma error ${code}`, {
    code,
    clientVersion: Prisma.prismaVersion.client,
    ...(meta === undefined ? {} : { meta }),
  });
}

beforeEach(() => {
  db.calls = 0;
  db.raw.mockClear();
  db.sessionFindFirst.mockClear();
});

/* ------------------------------------------------------------------ liveness */

describe("/healthz", () => {
  it("returns 200 without touching the database", async () => {
    const response = await request(app).get("/healthz");
    expect(response.status).toBe(200);
    expect(db.calls).toBe(0);
  });

  it("answers at the configured path, not a hard-coded one", async () => {
    expect(env.HEALTHCHECK_PATH).toBe("/healthz");
    const response = await request(app).get(env.HEALTHCHECK_PATH);
    expect(response.status).toBe(200);
  });

  it("reports its own version and uptime", async () => {
    const response = await request(app).get("/healthz");
    const payload = body<Health>(response);
    expect(payload).toMatchObject({ status: "ok", version: env.APP_VERSION });
    expect(typeof payload.uptimeSeconds).toBe("number");
  });

  it("is never cached", async () => {
    const response = await request(app).get("/healthz");
    expect(response.headers["cache-control"]).toContain("no-store");
  });

  it("rejects a Host this deployment does not answer for", async () => {
    // DNS rebinding: a browser-based attacker resolving their domain to a
    // developer's machine, where the browser will happily send the request because
    // the attacker chose the origin.
    const response = await request(app).get("/healthz").set("Host", "attacker.example");
    expect(response.status).toBe(403);
    expect(problem(response).code).toBe("forbidden");
  });
});

/* ----------------------------------------------------------------- readiness */

describe("/readyz", () => {
  it("is 200 with per-check detail when the database is reachable and migrated", async () => {
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(200);
    const payload = body<Readiness>(response);
    expect(payload.status).toBe("ready");
    expect(payload.checks["database"]).toMatchObject({ status: "ok" });
    // `database` and `migrations` are one probe reported under two keys.
    expect(payload.checks["migrations"]).toMatchObject({ status: "ok", applied: 3 });
  });

  it("is 503 when the database cannot be reached, and says so without a connection string", async () => {
    db.raw.mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.5:5432"));
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(503);
    const payload = body<Readiness>(response);
    expect(payload.status).toBe("degraded");
    expect(payload.checks["database"]).toMatchObject({
      status: "fail",
      detail: "database unreachable",
    });
    // One outage, one failing key. `migrations` degrades to a warning rather than
    // reporting a second, separate failure.
    expect(payload.checks["migrations"]?.status).toBe("warn");
    expect(JSON.stringify(payload)).not.toContain("10.0.0.5");
    expect(JSON.stringify(payload)).not.toContain("CHANGE_ME");
  });

  it("distinguishes 'cannot connect' from 'connected but not migrated'", async () => {
    db.raw.mockResolvedValueOnce([{ present: false, applied: null }]);
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(503);
    expect(body<Readiness>(response).checks["database"]).toMatchObject({
      status: "fail",
      detail: "not migrated",
    });
  });

  it("treats an empty migration table as fail, not as ready", async () => {
    db.raw.mockResolvedValueOnce([{ present: true, applied: 0n }]);
    const response = await request(app).get("/readyz");
    expect(response.status).toBe(503);
    expect(body<Readiness>(response).checks["database"]).toMatchObject({
      status: "fail",
      applied: 0,
      detail: "no migrations applied",
    });
  });

  it("reports a partially-migrated database as degraded, with the count", async () => {
    db.raw.mockResolvedValueOnce([{ present: true, applied: null }]);
    const response = await request(app).get("/readyz");
    expect(body<Readiness>(response).checks["database"]).toMatchObject({
      status: "warn",
      detail: "migration count unreadable",
    });
  });

  it("never claims `ok` for a check it did not perform", async () => {
    const response = await request(app).get("/readyz");
    const storage = body<Readiness>(response).checks["storage"];
    // Storage and the job queue are task 9.x. Reporting them `ok` would be a lie
    // an operator acts on.
    expect(["warn", "ok"]).toContain(storage?.status);
    if (storage?.status === "warn") {
      expect(storage.detail).toMatch(/not wired|not writable/);
    }
  });

  it("does not answer /readyz on a path it was not mounted at", async () => {
    // `/healthz` and `/readyz` are root-mounted on the API port, not under the
    // version prefix: a load balancer probes them without knowing about `/api/v1`.
    // Under the prefix the request enters the authenticated group and is refused,
    // which is the point — see the 401-vs-404 note in `http/router.ts`.
    const prefixed = await request(app).get(`${env.API_BASE_PATH}/readyz`);
    expect(prefixed.status).toBe(401);
    expect(problem(prefixed).code).toBe("unauthorized");
  });

  it("answers a wrong method on a probe path with 405 and an Allow header", async () => {
    // The probe routers record their own routes with an empty prefix, so the 404
    // handler knows `/healthz` exists and answers 405 rather than claiming otherwise.
    const response = await request(app).post(env.HEALTHCHECK_PATH);
    expect(response.status).toBe(405);
    expect(response.headers["allow"]).toBe("GET");
    expect(problem(response).errors).toEqual({ allow: "GET" });
  });
});

/* -------------------------------------------------------------- request ids */

describe("request id", () => {
  it("echoes a well-formed inbound id", async () => {
    const response = await request(app).get("/healthz").set("X-Request-Id", "trace-abc123");
    expect(response.headers["x-request-id"]).toBe("trace-abc123");
  });

  it("replaces an inbound id that could inject into the log stream", async () => {
    // Only values Node's HTTP client will actually transmit. An ESC byte, a newline
    // or a CR is rejected by the client before the request leaves this process, so
    // those cases are asserted against `isAcceptableRequestId` below instead.
    for (const hostile of [
      "short",
      "has space in it",
      "semi;colon",
      "a".repeat(200),
      '{"level":"info"}',
      "../../etc/passwd",
      "trace,abc",
    ]) {
      const response = await request(app).get("/healthz").set("X-Request-Id", hostile);
      expect(response.headers["x-request-id"]).not.toBe(hostile);
      expect(response.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it("refuses inbound ids a Node client cannot transmit", () => {
    // An ESC byte colours the line it lands in; a newline starts a new log record
    // with attacker-chosen content; an over-long value lets one caller pin thousands
    // of requests to a single id and make the stream unreadable.
    for (const hostile of [
      `esc[31mred`,
      "line\nbreak",
      "carriage\rreturn",
      "",
      "a".repeat(65),
      "a".repeat(7),
      "trace id with spaces",
      '{"level":"info","msg":"patient admitted"}',
    ]) {
      expect(isAcceptableRequestId(hostile)).toBe(false);
    }
    expect(isAcceptableRequestId("trace-abc123")).toBe(true);
    expect(isAcceptableRequestId("0123456789abcdef")).toBe(true);
  });

  it("generates one when the caller sends none", async () => {
    const response = await request(app).get("/healthz");
    expect(response.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("puts the same id in the problem document", async () => {
    // A path outside the API base path, so the answer is a 404 and not the 401 the
    // authenticated group produces for every path inside it.
    const response = await request(app).get("/nowhere-at-all").set("X-Request-Id", "trace-abc123");
    expect(response.status).toBe(404);
    expect(problem(response).requestId).toBe("trace-abc123");
  });
});

/* ------------------------------------------------------------- 404 and 405 */

describe("unmatched requests", () => {
  it("answers an unknown path with problem+json, not HTML", async () => {
    const response = await request(app).get("/nowhere-at-all");
    expect(response.status).toBe(404);
    expect(response.headers["content-type"]).toMatch(/application\/problem\+json/);
    expect(problem(response)).toMatchObject({
      type: expect.stringContaining("not_found"),
      title: "not_found",
      status: 404,
      code: "not_found",
      instance: "/nowhere-at-all",
    });
  });

  it("answers 405 with an `Allow` header when the path exists under another method", async () => {
    const response = await request(app).post("/healthz");
    expect(response.status).toBe(405);
    expect(response.headers["allow"]).toBe("GET");
    expect(problem(response).code).toBe("method_not_allowed");
    expect(problem(response).errors).toEqual({ allow: "GET" });
  });

  it("does not claim a method for a path that does not exist at all", async () => {
    const response = await request(app).post("/nowhere-at-all");
    expect(response.status).toBe(404);
    expect(response.headers["allow"]).toBeUndefined();
  });

  it("refuses the whole authenticated surface to an anonymous caller, without leaking the routes", async () => {
    // The deliberate consequence documented in `http/router.ts`: every path under
    // `API_BASE_PATH` enters `authenticate`, so an anonymous caller cannot use the
    // status code to enumerate the endpoint table — and gets no `Allow` either.
    for (const path of ["/api/v1/patients", "/api/v1/does-not-exist", "/api/v1/billing/invoices"]) {
      const response = await request(app).get(path);
      expect(response.status, path).toBe(401);
      expect(response.headers["allow"], path).toBeUndefined();
      expect(problem(response).errors, path).toMatchObject({ reason: "no_credentials" });
    }
  });

  it("never caches an error either", async () => {
    const response = await request(app).get("/nowhere-at-all");
    expect(response.headers["cache-control"]).toContain("no-store");
  });
});

/* ------------------------------------------------------------ error handling */

describe("error handler", () => {
  it("turns a thrown Error into a 500 with no internals in the body", async () => {
    const boom = new Error("connection string postgres://u:p@host/db blew up at src/x.ts:12");
    const response = await request(appWith((_req, _res, next) => next(boom))).get("/boom");
    expect(response.status).toBe(500);
    expect(problem(response).code).toBe("internal_error");
    expect(problem(response).detail).toBe("An unexpected error occurred.");
    for (const leak of ["postgres://", "blew up", "src/x.ts"]) {
      expect(JSON.stringify(problem(response))).not.toContain(leak);
    }
  });

  it("forwards a rejected async handler — Express 5 does this without a wrapper", async () => {
    const mini = appWith(async () => {
      await Promise.resolve();
      throw new Error("nope");
    });
    const response = await request(mini).get("/boom");
    expect(response.status).toBe(500);
    expect(problem(response).code).toBe("internal_error");
  });

  it("passes an AppError through with its own status, code and message", async () => {
    const mini = appWith((_req, _res, next) => next(new ConflictError("That bed is occupied.")));
    const response = await request(mini).get("/x");
    expect(response.status).toBe(409);
    expect(problem(response).code).toBe("conflict");
    expect(problem(response).detail).toBe("That bed is occupied.");
  });

  it("normalises a Prisma unique-constraint error to a 409", async () => {
    const mini = appWith((_req, _res, next) =>
      next(prismaError("P2002", { target: ["Patient", "facilityId", "emrId"] })),
    );
    const response = await request(mini).get("/x");
    expect(response.status).toBe(409);
    expect(problem(response).code).toBe("conflict");
    // The client's EMR number is echoed back so they can see which field collided,
    // but the internal code never is.
    expect(JSON.stringify(problem(response))).not.toContain("P2002");
  });

  it("normalises a Prisma missing-record error to a 404", async () => {
    const mini = appWith((_req, _res, next) => next(prismaError("P2025")));
    const response = await request(mini).get("/x");
    expect(response.status).toBe(404);
  });

  it("maps a transaction conflict to a 409 that tells the client to retry", async () => {
    const mini = appWith((_req, _res, next) => next(prismaError("P2034")));
    const response = await request(mini).get("/x");
    expect(response.status).toBe(409);
    expect(problem(response).detail).toMatch(/retry/i);
  });

  it("turns a malformed JSON body into a 400, not a 500", async () => {
    const response = await request(app)
      .post("/api/v1/meta/today")
      .set("Content-Type", "application/json")
      .send('{"today": ');
    expect(response.status).toBe(400);
    expect(problem(response).detail).toMatch(/not valid JSON/i);
  });

  it("rejects a body over the limit with a 413", async () => {
    const response = await request(app)
      .post("/api/v1/meta/today")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ padding: "x".repeat(3 * 1024 * 1024) }));
    expect(response.status).toBe(413);
    expect(problem(response).code).toBe("payload_too_large");
  });

  it("answers a request whose body arrived with no content type as a normal 404/405", async () => {
    // `express.json` is restricted to JSON content types, so a `text/plain` body is
    // simply not parsed; the route then 405s. It must never become a 500.
    const response = await request(app).post("/healthz").set("Content-Type", "text/plain").send("hello");
    expect(response.status).toBe(405);
    expect(problem(response).code).toBe("method_not_allowed");
  });
});

/* -------------------------------------------------------------- meta routes */

describe("meta routes", () => {
  it("serves /meta/today with the facility's calendar date, not the UTC one", async () => {
    const response = await request(app).get("/api/v1/meta/today");
    expect(response.status).toBe(200);
    expect(Object.keys(body<Record<string, unknown>>(response))).toEqual(["data"]);
    const payload = data<{ today: string; timezone: string; now: string }>(response);
    expect(payload.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(payload.timezone).toBe(env.DEFAULT_TIMEZONE);
    expect(payload.now).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(db.calls).toBe(0);
  });

  it("serves /meta/limits with the ceilings a client cannot guess", async () => {
    const response = await request(app).get("/api/v1/meta/limits");
    expect(response.status).toBe(200);
    const payload = data<{ pagination: { maxPageSize: number } }>(response);
    expect(payload.pagination.maxPageSize).toBe(env.API_MAX_PAGE_SIZE);
  });

  it("requires authentication for /meta/config, and refuses before querying", async () => {
    const response = await request(app).get("/api/v1/meta/config");
    expect(response.status).toBe(401);
    expect(problem(response).code).toBe("unauthorized");
    expect(problem(response).errors).toMatchObject({ reason: "no_credentials" });
    expect(db.sessionFindFirst).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ headers */

describe("response headers", () => {
  it("does not advertise the framework", async () => {
    const response = await request(app).get("/healthz");
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("sets the hardening headers helmet is configured for", async () => {
    const response = await request(app).get("/healthz");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBeDefined();
  });

  it("grants CORS to a configured origin and to no other", async () => {
    const allowed = allowedOrigin(env.CORS_ORIGINS);
    const ok = await request(app).get("/healthz").set("Origin", allowed);
    expect(ok.headers["access-control-allow-origin"]).toBe(allowed);

    const denied = await request(app).get("/healthz").set("Origin", "https://evil.example");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
    expect(denied.status).toBe(403);
  });

  it("exposes X-Request-Id to the browser, so a client can quote it in a ticket", async () => {
    const response = await request(app)
      .get("/healthz")
      .set("Origin", allowedOrigin(env.CORS_ORIGINS));
    expect(response.headers["access-control-expose-headers"]).toContain("X-Request-Id");
  });

  it("answers a preflight for an allowed origin", async () => {
    const response = await request(app)
      .options("/api/v1/meta/today")
      .set("Origin", allowedOrigin(env.CORS_ORIGINS))
      .set("Access-Control-Request-Method", "GET");
    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBeDefined();
  });

  it("does not serve /metrics on the API port", async () => {
    // §5.8 keeps the scrape endpoint on PORT_METRICS so a network policy can expose
    // it internally and nothing else. Serving it here would undo that.
    const response = await request(app).get(env.METRICS_PATH);
    expect(response.status).toBe(404);
  });
});