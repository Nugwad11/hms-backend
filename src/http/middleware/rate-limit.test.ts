/**
 * Rate limiting — §5.6.
 *
 * The behaviour worth protecting is the 429 *document*, not the counting. Counting is
 * `express-rate-limit`'s job and it is well tested; what this suite checks is that the
 * rejection is the same `application/problem+json` every other failure produces, that
 * the client is told how long to wait, and — the part that is easy to get wrong — that
 * a request which failed for some *other* reason does not consume a caller's budget.
 *
 * Keying gets its own group because it is a deliberate departure from the library
 * default. Behind one hospital NAT or one egress proxy, every request shares an address,
 * so an IP-keyed limit either does nothing or locks out the building.
 */
import express, { type Express, type Request, type Response } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { env } from "../../config/env.js";
import { createRateLimit, isMutating, looksLikeSearch } from "./rate-limit.js";
import { requestContext } from "./request-context.js";
import { setActor, type Actor } from "../../platform/db/request-context.js";
import { errorHandler } from "./error-handler.js";
import { problem } from "../../test-support/http.js";

const LONG_WINDOW = 60_000;

function actor(userId: string): Actor {
  return {
    userId,
    email: "user@example.test",
    displayName: "Test User",
    facilityId: "6f1a1f2c-7c3a-4a5f-9d1e-2b3c4d5e6f70",
    permissions: new Set(["patients:read"]),
    sessionId: "c0c0c0c0-0000-4000-8000-000000000002",
  };
}

/**
 * An app with one limiter in front of one route.
 *
 * `handler` stands in for the business logic, so a test can make it succeed or fail
 * without dragging a module into the file.
 */
function limited(
  options: { limit: number; windowMs?: number },
  handler: (req: Request, res: Response) => void = (_req, res) => res.json({ data: { ok: true } }),
): Express {
  const app = express();
  app.use(requestContext);
  app.use(createRateLimit({ windowMs: options.windowMs ?? LONG_WINDOW, limit: options.limit }));
  app.get("/thing", handler);
  app.use(errorHandler);
  return app;
}

/* ------------------------------------------------------------- the ceiling */

describe("exceeding a tier", () => {
  it("answers the first `limit` requests and rejects the next", async () => {
    const app = limited({ limit: 2 });
    expect((await request(app).get("/thing")).status).toBe(200);
    expect((await request(app).get("/thing")).status).toBe(200);
    expect((await request(app).get("/thing")).status).toBe(429);
  });

  it("answers a 429 as problem+json, like every other failure", async () => {
    // A limiter with its own `message` string produces a body no client can parse and
    // a content type no error handler understands.
    const app = limited({ limit: 1 });
    await request(app).get("/thing");
    const response = await request(app).get("/thing");
    expect(response.status).toBe(429);
    expect(response.headers["content-type"]).toContain("application/problem+json");
    expect(problem(response).code).toBe("rate_limited");
  });

  it("states the limit, the window and when to try again", async () => {
    // A 429 without a retry hint is indistinguishable from a ban.
    const app = limited({ limit: 1, windowMs: 90_000 });
    await request(app).get("/thing");
    const response = await request(app).get("/thing");
    const document = problem(response);
    expect(document.status).toBe(429);
    expect(document.errors).toMatchObject({ limit: "1", windowMs: 90_000, retryAfterSeconds: 90 });
  });

  it("publishes the draft-7 headers, so a client can back off without parsing the body", async () => {
    // Draft 7 is a *single* structured `RateLimit` field list plus a `RateLimit-Policy`
    // describing the quota. It is not the draft-6 triplet of `RateLimit-Limit` /
    // `-Remaining` / `-Reset`, and it is not the pre-standard `X-RateLimit-*`. A client
    // written against the wrong one of those reads `undefined` and backs off blind.
    const app = limited({ limit: 1 });
    const allowed = await request(app).get("/thing");
    expect(allowed.headers["ratelimit-policy"]).toBe("1;w=60");
    expect(allowed.headers["ratelimit"]).toBe("limit=1, remaining=0, reset=60");

    const rejected = await request(app).get("/thing");
    expect(rejected.headers["ratelimit"]).toBe("limit=1, remaining=0, reset=60");
    // A 429 also carries the one header a client can act on without parsing: seconds.
    expect(rejected.headers["retry-after"]).toBe("60");
  });

  it("sets the legacy `X-RateLimit-*` headers to nothing", async () => {
    // `legacyHeaders: false`. Two competing header conventions on one response is how a
    // client ends up reading the older one and ignoring the reset.
    const app = limited({ limit: 5 });
    const response = await request(app).get("/thing");
    expect(response.headers["x-ratelimit-limit"]).toBeUndefined();
    expect(response.headers["x-ratelimit-remaining"]).toBeUndefined();
  });

  it("keeps the counter per tier rather than shared between tiers", async () => {
    // Two limiters of one request each: exhausting one must not exhaust the other.
    // Each limiter is attached to its own route, not with `app.use` — `app.use` runs
    // for every path after it, so a globally-mounted first limiter would count the
    // second route's traffic and reject it, which would test the mounting rather than
    // the isolation.
    const app = express();
    app.use(requestContext);
    const first = createRateLimit({ windowMs: LONG_WINDOW, limit: 1 });
    const second = createRateLimit({ windowMs: LONG_WINDOW, limit: 1 });
    app.get("/first", first, (_req, res) => res.json({}));
    app.get("/second", second, (_req, res) => res.json({}));
    app.use(errorHandler);

    expect((await request(app).get("/first")).status).toBe(200);
    expect((await request(app).get("/second")).status).toBe(200);
    expect((await request(app).get("/second")).status).toBe(429);
  });
});

/* ---------------------------------------------------------- failed requests */

/**
 * Lets the library's post-response bookkeeping run.
 *
 * `skipFailedRequests` is implemented by listening for the response's `finish` event
 * and *then* awaiting `requestWasSuccessful` before decrementing the counter. A test
 * that sends the next request the instant supertest resolves its promise is racing
 * that decrement, and would fail intermittently rather than always — the worst kind
 * of failure to hand to whoever runs this next. One macrotask is enough: the
 * `finish` listener resolves its promise synchronously, so a single turn of the event
 * loop drains the whole chain.
 */
async function settled(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("requests that failed for another reason", () => {
  it("does not count a 5xx against the caller's budget", async () => {
    // `skipFailedRequests`. A client whose database query times out should not also be
    // throttled for the retries it makes because of that.
    const app = limited({ limit: 1 }, (_req, res) => {
      res.status(500).json({ error: "boom" });
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await request(app).get("/thing")).status).toBe(500);
      await settled();
    }
  });

  it("counts a 4xx, because a client that keeps sending bad requests is the problem", async () => {
    const app = limited({ limit: 2 }, (_req, res) => {
      res.status(400).json({ error: "bad" });
    });
    await request(app).get("/thing");
    await settled();
    await request(app).get("/thing");
    await settled();
    expect((await request(app).get("/thing")).status).toBe(429);
  });

  it("does not charge a rejected request, so backing off is not punished", async () => {
    // Only the counter can tell these two behaviours apart. Once a caller is over
    // budget, every further request is a 429 whether the rejections are charged or
    // not — so a status-code assertion here would pass under both implementations
    // and prove nothing. The difference only shows up when the window eventually
    // resets, which no test should have to wait a minute to observe.
    const limiter = createRateLimit({ windowMs: LONG_WINDOW, limit: 1 });
    let key = "";
    const app = express();
    app.use(requestContext);
    app.use(limiter);
    // `express-rate-limit` v8 attaches its per-request info at runtime but does not
    // augment Express's `Request`, so the one field this test needs is declared here
    // rather than read off an unresolved type.
    app.get("/thing", (req, res) => {
      key = (req as Request & { rateLimit: { key: string } }).rateLimit.key;
      res.json({});
    });
    app.use(errorHandler);

    await request(app).get("/thing");
    await settled();
    await request(app).get("/thing");
    await settled();

    // One request's worth of budget, not two: the 429 was refunded.
    expect((await limiter.getKey(key))?.totalHits).toBe(1);
  });
});

/* ------------------------------------------------------------------ keying */

describe("keying", () => {
  /** Two users behind the same NAT — one address, two budgets. */
  function sharedAddressApp(): Express {
    const app = express();
    app.use(requestContext);
    app.use((req, _res, next) => {
      setActor(actor(String(req.headers["x-user"] ?? "a")));
      next();
    });
    app.use(createRateLimit({ windowMs: LONG_WINDOW, limit: 1 }));
    app.get("/thing", (_req, res) => res.json({ data: { ok: true } }));
    app.use(errorHandler);
    return app;
  }

  it("gives two authenticated callers separate budgets from one address", async () => {
    // The reason the key is the actor and not the IP. Behind a hospital NAT, an
    // IP-keyed limit of any useful size does nothing; a small one locks out everyone.
    const app = sharedAddressApp();
    expect((await request(app).get("/thing").set("x-user", "a")).status).toBe(200);
    expect((await request(app).get("/thing").set("x-user", "b")).status).toBe(200);
  });

  it("rejects the caller that exceeded their own budget, and only them", async () => {
    const app = sharedAddressApp();
    await request(app).get("/thing").set("x-user", "a");
    expect((await request(app).get("/thing").set("x-user", "a")).status).toBe(429);
    expect((await request(app).get("/thing").set("x-user", "b")).status).toBe(200);
  });

  it("falls back to the address when nobody is authenticated", async () => {
    // The only identity available before login, and the correct choice for the login
    // tier specifically — that tier exists to stop credential stuffing, which is
    // measured in attempts per source.
    const app = limited({ limit: 1 });
    expect((await request(app).get("/thing")).status).toBe(200);
    expect((await request(app).get("/thing")).status).toBe(429);
  });

  it("uses one counter for every tier of the same tier", async () => {
    // A client cannot dodge a limit by alternating between two endpoints on the same
    // tier; they are one limiter, which is the point of a tier.
    const app = express();
    app.use(requestContext);
    app.use(createRateLimit({ windowMs: LONG_WINDOW, limit: 2 }));
    app.get("/a", (_req, res) => res.json({}));
    app.get("/b", (_req, res) => res.json({}));
    app.use(errorHandler);
    await request(app).get("/a");
    await request(app).get("/b");
    expect((await request(app).get("/a")).status).toBe(429);
  });
});

/* ------------------------------------------------------------ tier helpers */

describe("isMutating", () => {
  it("recognises the four verbs that change state", () => {
    for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) expect(isMutating(verb)).toBe(true);
  });

  it("treats reads as non-mutating, whatever their case", () => {
    for (const verb of ["GET", "HEAD", "OPTIONS", "get"]) expect(isMutating(verb)).toBe(false);
  });
});

describe("looksLikeSearch", () => {
  const req = (path: string, query: Record<string, string> = {}): Request =>
    ({ path, query } as unknown as Request);

  it("recognises a search path segment", () => {
    expect(looksLikeSearch(req("/api/v1/patients/search"))).toBe(true);
    expect(looksLikeSearch(req("/api/v1/patients/patient-lookup"))).toBe(true);
  });

  it("recognises a lookup endpoint by its suffix", () => {
    expect(looksLikeSearch(req("/api/v1/emr/lookup"))).toBe(true);
  });

  it("recognises the free-text query keys", () => {
    expect(looksLikeSearch(req("/api/v1/patients", { q: "obi" }))).toBe(true);
    expect(looksLikeSearch(req("/api/v1/patients", { search: "obi" }))).toBe(true);
    expect(looksLikeSearch(req("/api/v1/patients", { term: "obi" }))).toBe(true);
  });

  it("recognises a patient-ID lookup, which is the record-enumeration vector", () => {
    expect(looksLikeSearch(req("/api/v1/patients", { emrId: "EMR/16/05/0001" }))).toBe(true);
  });

  it("ignores an ordinary list request", () => {
    expect(looksLikeSearch(req("/api/v1/patients", { status: "active" }))).toBe(false);
  });

  it("ignores a header that claims to be a search", () => {
    // A header can be spoofed to dodge the limit, which is the opposite of the point.
    const withHeader = { path: "/api/v1/patients", query: {}, headers: { search: "1" } } as unknown as Request;
    expect(looksLikeSearch(withHeader)).toBe(false);
  });
});

/* ------------------------------------------------------------ construction */

describe("createRateLimit", () => {
  it("returns a three-argument handler, not a factory", () => {
    // The rule from `security.ts`: an exported `RequestHandler` is the handler. A
    // zero-argument factory here would satisfy `RequestHandler`, typecheck, and hang
    // every request it was mounted on.
    expect(createRateLimit({ windowMs: LONG_WINDOW, limit: 1 }).length).toBe(3);
  });

  it("uses the production numbers for the global tier", () => {
    expect(env.RATE_LIMIT_MAX).toBeGreaterThan(0);
    expect(env.RATE_LIMIT_WINDOW_MS).toBeGreaterThan(0);
  });

  it("keeps the auth tier tighter than the global one", () => {
    // Credential stuffing is measured against the login endpoint specifically. An auth
    // limit that is not the tightest of the four is not doing its job.
    expect(env.RATE_LIMIT_AUTH_MAX).toBeLessThan(env.RATE_LIMIT_MAX);
  });
});