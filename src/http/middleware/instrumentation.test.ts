/**
 * Route tagging and HTTP metrics.
 *
 * Two properties matter here and both are easy to lose silently.
 *
 * **The label is the pattern, never the path.** If `routePattern` ever returned
 * `req.path`, every assertion would still pass for `/patients` — the bug only shows up
 * on a route *with* a parameter, where one request becomes two metric series. So the
 * parameterised case is the one that is asserted directly.
 *
 * **Registration order matters.** `instrumentation` registers its `finish` listener
 * before the access logger does, because Node runs listeners in registration order and
 * a listener added afterwards would tag the context after the log line was written.
 * `app.ts` therefore mounts `instrumentation()` before `requestLogger()`. A test that
 * only checked "a tag exists" could not tell the two orderings apart, so the suite
 * reads the tag back *after* the response has finished.
 */
import express, { Router, type Express, type Request, type Response } from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { env } from "../../config/env.js";
import { runWithContext, getContext } from "../../platform/db/request-context.js";
import { auditContext, normaliseIp } from "./audit.js";
import { instrumentation, routePattern, tagMount, UNMATCHED_ROUTE } from "./instrumentation.js";
import { notFoundHandler } from "./not-found.js";
import { requestContext } from "./request-context.js";
import { sendProblem } from "../response.js";
import { metricsRegistry, activeRequests } from "../routes/metrics.js";

/** One labelled sample from the registry. */
interface Sample {
  labels: Record<string, string>;
  value: number;
}

/** The summed `http_requests_total` count for one `route` label. */
async function requestsFor(route: string): Promise<number> {
  const all = await metricsRegistry.getMetricsAsJSON();
  const metric = all.find((m) => m.name === "http_requests_total");
  const values = (metric?.values ?? []) as Sample[];
  return values.filter((v) => v.labels.route === route).reduce((sum, v) => sum + v.value, 0);
}

/** Calls `routePattern` with `route` on the request and `tags` on the context. */
function patternFor(route: unknown, tags: Record<string, string> | undefined): string {
  const req = { route } as unknown as Request;
  let pattern = "";
  runWithContext({ requestId: "test", startedAt: 0, tags }, () => {
    pattern = routePattern(req);
  });
  return pattern;
}

describe("routePattern", () => {
  it("joins the base path, the mount prefix and the matched route", () => {
    expect(patternFor({ path: "/:emrId" }, { mount: "/patients" })).toBe(`${env.API_BASE_PATH}/patients/:emrId`);
  });

  it("labels the pattern, not the path a patient actually requested", () => {
    // The whole reason the function exists. Two patients must be one time series.
    const a = patternFor({ path: "/:emrId" }, { mount: "/patients" });
    const b = patternFor({ path: "/:emrId" }, { mount: "/patients" });
    expect(a).toBe(b);
    expect(a).not.toContain("EMR/16/05/0001");
  });

  it("falls back to the mount prefix when no route matched", () => {
    // `POST /patients` against a GET-only route really did fail at the `/patients`
    // level, so that is the honest label — not the mount alone, and not the raw path.
    expect(patternFor(undefined, { mount: "/patients" })).toBe(`${env.API_BASE_PATH}/patients`);
  });

  it("handles a route path registered as an array", () => {
    expect(patternFor({ path: ["/legacy", "/old-patients"] }, { mount: "/patients" })).toBe(
      `${env.API_BASE_PATH}/patients/legacy`,
    );
  });

  it("falls back to the mount prefix for a RegExp pattern, which has no template", () => {
    // Labelling a regex route with its own source would create one series per distinct
    // regular expression — bounded by the code, but not by anything an operator reads.
    expect(patternFor({ path: /^\/raw$/ }, { mount: "/files" })).toBe(`${env.API_BASE_PATH}/files`);
  });

  it("omits the separator when the route registered the mount root", () => {
    // `/meta` + `/` must not become `/api/v1/meta//`, which matches no real route.
    expect(patternFor({ path: "/" }, { mount: "/meta" })).toBe(`${env.API_BASE_PATH}/meta`);
  });

  it("produces the base path alone when nothing recorded a mount", () => {
    expect(patternFor(undefined, undefined)).toBe(env.API_BASE_PATH);
  });

  it("never produces a doubled slash", () => {
    expect(patternFor({ path: "/today" }, { mount: "" })).toBe(`${env.API_BASE_PATH}/today`);
    expect(patternFor({ path: "/today" }, { mount: "/" })).toBe(`${env.API_BASE_PATH}/today`);
  });
});

/* ---------------------------------------------------------- the middleware */

/**
 * A miniature of `app.ts`'s ordering, with the context readable after the response.
 *
 * The capture listener is registered after `instrumentation`'s own, runs for every
 * request, and its body closes over the request's `AsyncLocalStorage` scope. Node runs
 * `finish` listeners in registration order, so what it reads is exactly the tag the
 * access logger would have seen — the property that depends on mount order, and the
 * reason `app.ts` puts `instrumentation()` before `requestLogger()`.
 */
function instrumentedApp(routes: (router: Router) => void): { app: Express; tagged: () => string | undefined } {
  let tag: string | undefined;
  const app = express();
  app.use(requestContext);
  app.use(instrumentation);
  app.use((_req: Request, res: Response, next) => {
    res.on("finish", () => {
      tag = getContext()?.tags?.["route"];
    });
    next();
  });

  const patients = Router();
  routes(patients);
  app.use(`${env.API_BASE_PATH}/patients`, tagMount("/patients"), patients);

  const health = Router();
  health.get(env.HEALTHCHECK_PATH, (_req, res) => res.json({ status: "ok" }));
  app.use(health);

  app.use((req: Request, res: Response) => {
    notFoundHandler(req, res, (err: unknown) => sendProblem(res, err, getContext()?.requestId));
  });
  return { app, tagged: () => tag };
}

/**
 * `*emrId`, not `:emrId`.
 *
 * EMR ids are `EMR/16/05/0001` — four segments — and a `:param` segment matches exactly
 * one (see `scripts/probe-wildcard-routes.ts`). A `:emrId` route 404s on every real
 * patient, which would make the whole file test the wrong branch.
 */
const PATIENT_ROUTES = (router: Router): void => {
  router.get("/*emrId", (_req, res) => res.json({ data: { emrId: "EMR/16/05/0001" } }));
};

/** The metric label those routes produce. */
const PATIENT_LABEL = `${env.API_BASE_PATH}/patients/*emrId`;

describe("instrumentation", () => {
  beforeEach(() => {
    // The registry is module-global by design, so every assertion is a delta measured
    // against the value just before the request rather than an absolute count.
    activeRequests.set(0);
  });

  it("is a three-argument handler", () => {
    // A two-parameter version would be installed as error middleware and never run.
    expect(instrumentation.length).toBe(3);
  });

  it("tags the matched route pattern", async () => {
    const { app, tagged } = instrumentedApp(PATIENT_ROUTES);
    await request(app).get(`${env.API_BASE_PATH}/patients/EMR/16/05/0001`);
    expect(tagged()).toBe(PATIENT_LABEL);
  });

  it("tags an unmatched request as the mount prefix, never as the raw path", async () => {
    // A 404 that logged its own path would put patient identifiers into the log store
    // as metric and grouping labels — the exact leak the pattern exists to prevent.
    const { app, tagged } = instrumentedApp(PATIENT_ROUTES);
    await request(app).get(`${env.API_BASE_PATH}/patients`);
    expect(tagged()).toBe(`${env.API_BASE_PATH}/patients`);
    expect(tagged()).not.toContain("unmatched");
    expect(UNMATCHED_ROUTE).toBe("unmatched");
  });

  it("counts the request against the pattern", async () => {
    const before = await requestsFor(PATIENT_LABEL);
    const { app } = instrumentedApp(PATIENT_ROUTES);
    await request(app).get(`${env.API_BASE_PATH}/patients/EMR/16/05/0001`);
    expect(await requestsFor(PATIENT_LABEL)).toBe(before + 1);
  });

  it("counts two different patients as one series", async () => {
    const { app } = instrumentedApp(PATIENT_ROUTES);
    const before = await requestsFor(PATIENT_LABEL);
    await request(app).get(`${env.API_BASE_PATH}/patients/EMR/16/05/0001`);
    await request(app).get(`${env.API_BASE_PATH}/patients/EMR/16/05/0002`);
    expect(await requestsFor(PATIENT_LABEL)).toBe(before + 2);

    const all = await metricsRegistry.getMetricsAsJSON();
    const series = ((all.find((m) => m.name === "http_requests_total")?.values ?? []) as Sample[]).filter(
      (v) => v.labels.method === "GET",
    );
    // No series may mention a specific EMR id. A high-cardinality label is not a
    // slow leak, it is an outage: the series count grows with patient volume and the
    // scrape stops being affordable.
    expect(series.some((v) => (v.labels.route ?? "").includes("EMR/"))).toBe(false);
  });

  it("records the status code as a label, so an error rate can be computed", async () => {
    const { app } = instrumentedApp(PATIENT_ROUTES);
    await request(app).get(`${env.API_BASE_PATH}/patients/EMR/16/05/0001`);
    const all = await metricsRegistry.getMetricsAsJSON();
    const series = ((all.find((m) => m.name === "http_requests_total")?.values ?? []) as Sample[]).find(
      (v) => v.labels.route === PATIENT_LABEL,
    );
    expect(series?.labels.status).toBe("200");
  });

  it("leaves the in-flight gauge balanced after a request", async () => {
    // `Gauge.get()` is async in prom-client 15 and resolves to a metric description
    // whose `values` array holds the samples — not to a bare number. Reading `.value`
    // off it yields `undefined` and would fail for the wrong reason.
    const { app } = instrumentedApp(PATIENT_ROUTES);
    await request(app).get(`${env.API_BASE_PATH}/patients/EMR/16/05/0001`);
    const { values } = await activeRequests.get();
    expect(values.map((v) => v.value)).toEqual([0]);
  });

  it("excludes the health check from the metrics but still tags it", async () => {
    // Machines poll `/healthz` on a fixed schedule, so counting it makes the request
    // total and the p99 describe nothing a client did. It still gets a route tag, so a
    // failure there is attributable.
    const { app, tagged } = instrumentedApp(PATIENT_ROUTES);
    const before = await requestsFor("");
    const response = await request(app).get(env.HEALTHCHECK_PATH);
    expect(response.status).toBe(200);
    expect(await requestsFor("")).toBe(before);
    expect(tagged()).toBe("");
  });

  it("counts a request that matched nothing, so 4xx rates are not flattered", async () => {
    // An unmatched request still happened, and a metric that silently drops it makes the
    // error rate look better the more broken the deployment gets. The label is the
    // mount prefix, because that is the level at which routing failed.
    const { app } = instrumentedApp(PATIENT_ROUTES);
    const label = `${env.API_BASE_PATH}/patients`;
    const before = await requestsFor(label);
    const response = await request(app).get(`${env.API_BASE_PATH}/patients`);
    expect(response.status).toBe(404);
    expect(await requestsFor(label)).toBe(before + 1);
  });
});

/* ----------------------------------------------------------- audit context */

describe("normaliseIp", () => {
  it("unwraps an IPv4-mapped IPv6 address", () => {
    // A dual-stack socket reports IPv4; the proxy in front of it reports IPv6. Both are
    // the same client, and two spellings would mean two "users" for lockout purposes.
    expect(normaliseIp("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(normaliseIp("::FFFF:10.0.0.1")).toBe("10.0.0.1");
  });

  it("leaves a plain IPv4 address alone", () => {
    expect(normaliseIp("10.0.0.1")).toBe("10.0.0.1");
  });

  it("leaves a real IPv6 address alone", () => {
    expect(normaliseIp("2001:db8::1")).toBe("2001:db8::1");
  });

  it("does not unwrap a prefix that merely looks similar", () => {
    expect(normaliseIp("::ffff:10.0.0")).toBe("::ffff:10.0.0");
    expect(normaliseIp("::10.0.0.1")).toBe("::10.0.0.1");
  });
});

describe("auditContext", () => {
  it("records the client address and user agent on the context", async () => {
    let tags: Record<string, string> | undefined;
    const app = express();
    app.use(requestContext);
    app.use(auditContext);
    app.get("/x", (_req, res) => {
      tags = getContext()?.tags;
      res.json({});
    });
    await request(app).get("/x").set("User-Agent", "Mozilla/5.0 (test)");
    expect(tags?.["ua"]).toBe("Mozilla/5.0 (test)");
    expect(tags?.["ip"]).toBeDefined();
  });

  it("adds its tags without discarding the ones already on the context", async () => {
    // `tagMount` writes `mount`; `auditContext` must not clobber it, or the route tag
    // and the client address would overwrite one another depending on mount order.
    let tags: Record<string, string> | undefined;
    const app = express();
    app.use(requestContext);
    app.use(tagMount("/patients"));
    app.use(auditContext);
    app.get("/x", (_req, res) => {
      tags = getContext()?.tags;
      res.json({});
    });
    await request(app).get("/x");
    expect(tags?.["mount"]).toBe("/patients");
    expect(tags?.["ip"]).toBeDefined();
  });

  it("is a three-argument handler", () => {
    expect(auditContext.length).toBe(3);
  });
});