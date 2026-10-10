/**
 * The 404/405 handler and the route table behind it.
 *
 * This file earns its suite for one reason: the route table is built by reflection
 * over Express internals, and reflection that silently records nothing looks exactly
 * like reflection that works. An earlier version of `asRoute` guarded with
 * `Array.isArray(route.methods)` — which is false for every real route, because
 * `Route.methods` is a `{ get: true }` map — so the table stayed empty and every 405
 * quietly degraded to a 404. Nothing failed; the code was simply dead while reading
 * as live.
 *
 * So the first group asserts that routes are *recorded at all*, before anything else
 * asserts what the recorded table produces, and the `methods` shape is pinned
 * directly against a real Express layer rather than inferred from a working handler.
 */
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";

import express, { type Express, type Request, type Response, type Router } from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import type { ProblemDocument } from "../response.js";
import {
  allowedMethods,
  notFoundHandler,
  recordRouteMethods,
  recordRoutes,
  requireJsonBody,
  resetRouteTable,
} from "./not-found.js";
import { errorHandler } from "./error-handler.js";
import { problem } from "../../test-support/http.js";

/** What `notFoundHandler` forwards, before any renderer turns it into a response. */
interface Forwarded {
  status: number;
  code: string;
  detail: string;
  allow?: string | undefined;
}

/** Mounts `router` (if given) at `at`, then the 404/405 handler, capturing what it forwards. */
function appWithNotFound(router?: Router, at = ""): { app: Express; forwarded: () => Forwarded } {
  let last: Forwarded = { status: 0, code: "", detail: "" };
  const app = express();
  if (router) app.use(at, router);
  app.use((req: Request, res: Response, _next) => {
    notFoundHandler(req, res, (err: unknown) => {
      const e = err as { status?: number; code?: string; details?: { allow?: string } };
      last = { status: e.status ?? 0, code: e.code ?? "", detail: (err as Error).message, allow: e.details?.allow };
      // Answered here rather than left hanging, but with the status and headers the
      // real error handler would have produced, so header assertions stay meaningful.
      if (last.allow !== undefined) res.setHeader("Allow", last.allow);
      res.status(last.status).json(last);
    });
  });
  return { app, forwarded: () => last };
}

/** A router with several methods on one path, for the sorted-`Allow` assertion. */
function multiMethodRouter(): Router {
  const router = express.Router();
  router.route("/m").delete((_req, res) => res.json({}));
  router.route("/m").patch((_req, res) => res.json({}));
  router.route("/m").get((_req, res) => res.json({}));
  return router;
}

beforeEach(() => {
  // Every test starts from an empty table. Without this, the module-level `Map` makes
  // the suite order-dependent: a test recording `/api/v1/patients` would silently
  // supply the `Allow` header for a later test that recorded nothing.
  resetRouteTable();
});

/* ------------------------------------------------------------- recording */

describe("recordRoutes", () => {
  it("records a route at all", () => {
    // The assertion the `Array.isArray` bug would have failed. Every test below this
    // one passes vacuously against an empty table, so it comes first and stands alone.
    const router = express.Router();
    router.get("/patients", (_req, res) => res.json({}));
    recordRoutes("/api/v1", router);
    expect(allowedMethods("/api/v1/patients")).toEqual(["GET"]);
  });

  it("reads `Route.methods` as the map it is, not as an array", () => {
    const router = express.Router();
    router.get("/x", (_req, res) => res.json({}));
    const layer = router.stack?.[0] as unknown as { route: { methods: unknown } };
    expect(Array.isArray(layer.route.methods)).toBe(false);
    expect(Object.keys(layer.route.methods as object)).toEqual(["get"]);

    recordRoutes("", router);
    expect(allowedMethods("/x")).toEqual(["GET"]);
  });

  it("records every method a route answers, not just the first", () => {
    recordRoutes("", multiMethodRouter());
    expect(allowedMethods("/m")).toEqual(["DELETE", "GET", "PATCH"]);
  });

  it("omits `HEAD`, which `GET` already implies", () => {
    const router = express.Router();
    router.get("/h", (_req, res) => res.json({}));
    recordRoutes("", router);
    expect(allowedMethods("/h")).not.toContain("HEAD");
  });

  it("joins prefix and path with exactly one slash", () => {
    const router = express.Router();
    router.get("/patients", (_req, res) => res.json({}));
    recordRoutes("/api/v1", router);
    recordRoutes("/api/v1/", router);
    expect(allowedMethods("/api/v1/patients")).toEqual(["GET"]);
    // A doubled-slash pattern must not have been recorded as a second entry.
    expect(allowedMethods("//api/v1/patients")).toEqual([]);
  });

  it("joins an empty prefix, for a router mounted at the process root", () => {
    const router = express.Router();
    router.get("/healthz", (_req, res) => res.json({}));
    recordRoutes("", router);
    expect(allowedMethods("/healthz")).toEqual(["GET"]);
  });

  it("takes the first path when one route registers an array of paths", () => {
    // `router.get(["/a", "/b"], …)` sets `Route.path` to an array. Recording it as
    // `"a,b"` would answer a 405 for a path that exists.
    const router = express.Router();
    router.get(["/legacy", "/old-patients"], (_req, res) => res.json({}));
    recordRoutes("/api/v1", router);
    expect(allowedMethods("/api/v1/legacy")).toEqual(["GET"]);
  });

  it("merges rather than replaces when the same pattern is recorded twice", () => {
    // `createApp()` is called more than once in a test process, so `mount()` re-records
    // routes already in the table. Replacing the set would drop whichever registration
    // happened second and make `Allow` depend on mount order.
    const getOnly = express.Router();
    getOnly.get("/thing", (_req, res) => res.json({}));
    const postOnly = express.Router();
    postOnly.post("/thing", (_req, res) => res.json({}));
    recordRoutes("/api/v1", getOnly);
    recordRoutes("/api/v1", postOnly);
    expect(allowedMethods("/api/v1/thing")).toEqual(["GET", "POST"]);
  });

  it("ignores middleware layers, which carry no route", () => {
    const router = express.Router();
    router.use((_req, _res, next) => next());
    router.get("/after-middleware", (_req, res) => res.json({}));
    recordRoutes("", router);
    expect(allowedMethods("/")).toEqual([]);
    expect(allowedMethods("/after-middleware")).toEqual(["GET"]);
  });

  it("tolerates a router with no `stack`, which is what a bare stub has", () => {
    expect(() => recordRoutes("/api/v1", {})).not.toThrow();
  });
});

/* -------------------------------------------------------------- matching */

describe("allowedMethods", () => {
  beforeEach(() => {
    const router = express.Router();
    router.get("/patients", (_req, res) => res.json({}));
    router.post("/patients", (_req, res) => res.json({}));
    router.get("/patients/:emrId", (_req, res) => res.json({}));
    router.get("/patients/:emrId/visits", (_req, res) => res.json({}));
    recordRoutes("/api/v1", router);
  });

  it("matches a parameter segment against any single-segment value", () => {
    expect(allowedMethods("/api/v1/patients/abc")).toEqual(["GET"]);
  });

  it("treats one trailing slash as optional, because strict routing is off", () => {
    // Express matches `/patients/abc/` against `/patients/:emrId`. Asserting the
    // opposite here would mean the `Allow` header is missing on a URL that works.
    expect(allowedMethods("/api/v1/patients/abc/")).toEqual(["GET"]);
  });

  it("refuses a doubled trailing slash, which Express does not match either", () => {
    // `/patients/abc//` is a 404 upstream. Claiming it matches would advertise the
    // resource at a URL that does not exist.
    expect(allowedMethods("/api/v1/patients/abc//")).toEqual([]);
  });

  it("matches a collection and a nested resource on their own paths", () => {
    expect(allowedMethods("/api/v1/patients")).toEqual(["GET", "POST"]);
    expect(allowedMethods("/api/v1/patients/abc/visits")).toEqual(["GET"]);
  });

  it("does not match an empty parameter segment", () => {
    // `//` in the middle of a path is not a resource; `/patients/` normalises to the
    // collection and must not be answered with the parameterised route's `Allow`.
    expect(allowedMethods("/api/v1/patients//")).toEqual([]);
  });

  it("returns an empty list for a path nothing was registered on", () => {
    expect(allowedMethods("/api/v1/nothing-here")).toEqual([]);
  });
});

/* --------------------------------------------------- multi-segment wildcards */

describe("wildcard routes, whose parameters span slashes", () => {
  // EMR ids are `EMR/16/05/0001`, so `:emrId` cannot route them — a `:param` segment
  // matches exactly one segment, verified in `scripts/probe-wildcard-routes.ts`. The
  // patients module therefore has to use `*emrId`, and this group is what keeps the
  // 405 path reachable for every patient resource.

  beforeEach(() => {
    const router = express.Router();
    router.get("/*emrId", (_req, res) => res.json({}));
    router.delete("/*emrId", (_req, res) => res.json({}));
    recordRoutes("/api/v1/patients", router);
  });

  it("matches a four-segment EMR id", () => {
    expect(allowedMethods("/api/v1/patients/EMR/16/05/0001")).toEqual(["DELETE", "GET"]);
  });

  it("matches a single-segment id, which a wildcard also accepts", () => {
    expect(allowedMethods("/api/v1/patients/abc")).toEqual(["DELETE", "GET"]);
  });

  it("requires at least one segment, so the collection itself is not a match", () => {
    // Express answers 404 for `/patients` against `/patients/*emrId`; claiming a match
    // would tell a client that `DELETE /api/v1/patients` is allowed when it is not.
    expect(allowedMethods("/api/v1/patients")).toEqual([]);
    expect(allowedMethods("/api/v1/patients/")).toEqual([]);
  });
});

describe("the optional wildcard form", () => {
  it("matches the empty case that plain `*name` refuses", () => {
    const router = express.Router();
    router.get("/{*emrId}", (_req, res) => res.json({}));
    recordRoutes("/api/v1/patients", router);
    expect(allowedMethods("/api/v1/patients/")).toEqual(["GET"]);
    expect(allowedMethods("/api/v1/patients/EMR/16/05/0001")).toEqual(["GET"]);
  });

  it("refuses a wildcard that is not the last pattern segment", () => {
    // `/*emrId/visits` is not a form Express routes, so the comparison must not
    // invent an `Allow` for it. Fails closed: a 404 rather than a wrong 405.
    const router = express.Router();
    router.get("/*emrId/visits", (_req, res) => res.json({}));
    recordRoutes("/api/v1/patients", router);
    expect(allowedMethods("/api/v1/patients/EMR/16/visits")).toEqual([]);
  });
});

/* --------------------------------------------------------------- handler */

describe("notFoundHandler", () => {
  it("answers 405 with an `Allow` header when the path exists under another verb", async () => {
    const router = express.Router();
    router.get("/patients", (_req, res) => res.json({}));
    recordRoutes("/api/v1", router);
    const { app, forwarded } = appWithNotFound(router, "/api/v1");

    // Sanity first: the mounted router really does answer `GET`, so the 405 below is
    // about the verb rather than about the path being unknown.
    expect((await request(app).get("/api/v1/patients")).status).toBe(200);

    const response = await request(app).post("/api/v1/patients");
    expect(forwarded().status).toBe(405);
    expect(forwarded().code).toBe("method_not_allowed");
    expect(response.headers.allow).toBe("GET");
  });

  it("lists the methods in a stable, sorted order", async () => {
    const router = multiMethodRouter();
    recordRoutes("", router);
    const { app, forwarded } = appWithNotFound(router);
    await request(app).put("/m");
    expect(forwarded().allow).toBe("DELETE, GET, PATCH");
  });

  it("answers 404 for a path that was never registered", async () => {
    const router = express.Router();
    router.get("/patients", (_req, res) => res.json({}));
    recordRoutes("/api/v1", router);
    const { app, forwarded } = appWithNotFound(router, "/api/v1");

    const response = await request(app).get("/api/v1/doctors");
    expect(forwarded().status).toBe(404);
    expect(forwarded().code).toBe("not_found");
    // A 404 must not carry `Allow`: there is nothing here the caller may do.
    expect(response.headers.allow).toBeUndefined();
  });

  it("names the method and the full path in the 404 detail", async () => {
    const { app, forwarded } = appWithNotFound();
    await request(app).get("/api/v1/doctors");
    expect(forwarded().detail).toContain("GET");
    expect(forwarded().detail).toContain("/api/v1/doctors");
  });

  it("forwards the error instead of writing a body itself", async () => {
    // The handler owns no response format. `errorHandler` renders every failure, and a
    // second renderer here would be the one response that is not problem+json.
    const { app } = appWithNotFound();
    const response = await request(app).get("/nothing-here");
    expect(problem(response).code).toBe("not_found");
  });

  it("is a three-argument handler, so Express mounts it as ordinary middleware", () => {
    expect(notFoundHandler.length).toBe(3);
  });
});

/* ----------------------------------------------- single-route registration */

describe("recordRouteMethods", () => {
  it("records methods for a pattern with no router behind it", () => {
    recordRouteMethods("/api/v1", "/scripts/:id", ["get", "post"]);
    expect(allowedMethods("/api/v1/scripts/42")).toEqual(["GET", "POST"]);
  });

  it("upper-cases what it is given and drops `HEAD`", () => {
    recordRouteMethods("/api/v1", "/h", ["get", "head"]);
    expect(allowedMethods("/api/v1/h")).toEqual(["GET"]);
  });
});

describe("resetRouteTable", () => {
  it("empties the table, so one test cannot assert another's `Allow`", () => {
    recordRouteMethods("/api/v1", "/leaky", ["GET"]);
    expect(allowedMethods("/api/v1/leaky")).toEqual(["GET"]);
    resetRouteTable();
    expect(allowedMethods("/api/v1/leaky")).toEqual([]);
  });
});

/* --------------------------------------------------------- requireJsonBody */

/**
 * A `POST` carrying `Content-Length: 0` and nothing else — which is what every real
 * client sends, including supertest with no `.send()`.
 */
function postWithoutBody(app: Express): Promise<{ status: number; document: ProblemDocument }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const req = httpRequest({ host: "127.0.0.1", port, path: "/w", method: "POST" }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        raw += chunk;
      });
      res.on("end", () => {
        server.close();
        resolve({ status: res.statusCode ?? 0, document: JSON.parse(raw) as ProblemDocument });
      });
    });
    req.on("error", (err: Error) => {
      server.close();
      reject(err);
    });
    req.end();
  });
}

/**
 * Invokes `requireJsonBody` with a request that has no framing headers at all.
 *
 * That state cannot be produced over a socket: Node's HTTP client adds
 * `Content-Length: 0` to a bodyless `POST`, so `hasBody` is true and the guard takes
 * the "parsed to nothing" branch instead — which `postWithoutBody` covers. A proxy, an
 * HTTP/1.0 request, or a hand-written client can still send a `POST` with neither
 * header, so the branch is real and is tested here rather than left uncovered.
 */
type GuardRejection = { code?: string | undefined; errors?: Record<string, unknown> | undefined };

function callWithNoFramingHeaders(): GuardRejection | "passed" {
  const req = { headers: {}, body: undefined } as unknown as Request;
  // `| undefined` on both keys because `exactOptionalPropertyTypes` forbids assigning
  // a possibly-undefined value to an optional property that does not admit it.
  const result: GuardRejection = {};
  requireJsonBody(req, {} as Response, (err?: unknown) => {
    if (err === undefined) return;
    const e = err as { code?: string; details?: Record<string, unknown> };
    result.code = e.code;
    result.errors = e.details;
  });
  return Object.keys(result).length === 0 ? "passed" : result;
}

describe("requireJsonBody", () => {
  /** `express.json()` then the guard, which is the order `app.ts` mounts them in. */
  function jsonApp(): Express {
    const app = express();
    app.post("/w", express.json(), requireJsonBody, (_req, res) => res.json({ ok: true }));
    // The real renderer, so these assert the bytes a client receives rather than
    // Express's default handler's HTML error page.
    app.use(errorHandler);
    return app;
  }

  it("passes a request that sent an object", async () => {
    expect((await request(jsonApp()).post("/w").send({ a: 1 })).status).toBe(200);
  });

  it("rejects a request that arrived with no body at all", async () => {
    // Otherwise the handler reads `undefined.something` and the user is told a field is
    // missing when they never sent one.
    const { status, document } = await postWithoutBody(jsonApp());
    expect(status).toBe(400);
    expect(document.code).toBe("bad_request");
    expect(document.errors?.body).toBe("the body was empty");
  });

  it("rejects a request with no framing headers, naming the content type", () => {
    expect(callWithNoFramingHeaders()).toEqual({
      code: "bad_request",
      errors: { body: "send Content-Type: application/json with a JSON object" },
    });
  });

  it("rejects a body that arrived but parsed to nothing", async () => {
    const response = await request(jsonApp()).post("/w").set("Content-Type", "application/json").send("{}");
    expect(response.status).toBe(400);
    expect(problem(response).errors?.body).toBe("the body was empty");
  });

  it("is a three-argument handler", () => {
    expect(requireJsonBody.length).toBe(3);
  });
});