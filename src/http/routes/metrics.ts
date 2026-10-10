/**
 * Prometheus metrics — §5.8.
 *
 * `prom-client` on a dedicated port (`PORT_METRICS`), not the API port. Metrics
 * endpoints are scraped by machine and must not be reachable through the same
 * route table as patient data; splitting the port means a network policy can
 * expose scraping internally and nothing else.
 *
 * The metric set is deliberately small. A metric nobody alerts on is a cost on
 * every scrape and on the process's memory. What is here is what answers a
 * question: is it up, how fast, is it erroring, and is it saturated?
 */
import express, { Router, type Express } from "express";
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from "prom-client";

import { env } from "../../config/env.js";

/**
 * One registry per process.
 *
 * `prom-client`'s default registry is a module-level singleton, which makes two
 * calls to this function in the same process throw on duplicate metric names — and
 * makes tests order-dependent. Owning it explicitly makes both safe.
 */
export const metricsRegistry = new Registry();

metricsRegistry.setDefaultLabels({
  service: env.OTEL_SERVICE_NAME,
  version: env.APP_VERSION,
  env: env.NODE_ENV,
});

/** Node and Prisma process metrics: event loop lag, heap, GC, pool saturation. */
export function collectProcessMetrics(): void {
  // Guarded because `collectDefaultMetrics` registers on the default registry and
  // re-registering on ours is the only way to attach these to the right one.
  if (metricsRegistry.getSingleMetric("nodejs_eventloop_lag_seconds") !== undefined) return;
  collectDefaultMetrics({ register: metricsRegistry, prefix: env.METRICS_PREFIX });
}

/* ------------------------------------------------------------- HTTP metrics */

/** Buckets chosen for a clinical API: fast reads dominate, writes are the slow tail. */
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export const httpRequestDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request duration, by route and status",
  labelNames: ["method", "route", "status"] as const,
  buckets: DURATION_BUCKETS,
  registers: [metricsRegistry],
});

export const httpRequestsTotal = new Counter({
  name: "http_requests_total",
  help: "HTTP requests, by route and status",
  labelNames: ["method", "route", "status"] as const,
  registers: [metricsRegistry],
});

export const httpErrorsTotal = new Counter({
  name: "http_errors_total",
  help: "HTTP responses with a 4xx or 5xx status, by error code",
  labelNames: ["route", "code"] as const,
  registers: [metricsRegistry],
});

/** Which routes are affected, not how many requests happened. */
export const activeRequests = new Gauge({
  name: "http_requests_in_flight",
  help: "HTTP requests currently being processed",
  registers: [metricsRegistry],
});

/**
 * Counts responses by route.
 *
 * `route` is the Express route PATTERN, never the raw path. Labelling by raw path
 * would create one time series per patient — unbounded cardinality, and a
 * cardinality that is itself a patient list.
 */
export function observeResponse(method: string, route: string, status: number, durationMs: number): void {
  const labels = { method, route, status: String(status) };
  httpRequestDuration.observe(labels, durationMs / 1000);
  httpRequestsTotal.inc(labels);

  if (status >= 400) {
    httpErrorsTotal.inc({ route, code: status >= 500 ? "5xx" : "4xx" });
  }
}

export function requestStarted(): void {
  activeRequests.inc();
}

export function requestFinished(): void {
  activeRequests.dec();
}

/* ------------------------------------------------------------- domain metrics */

/**
 * Business-level gauges an operator actually alerts on.
 *
 * Backed by the `dashboard` module's read models when it lands. Declared now so the
 * names are fixed before a dashboard or alert references them — renaming a metric
 * after deployment silently breaks every recorded rule.
 */
export const clinicalBacklog = new Gauge({
  name: "meridian_clinical_backlog",
  help: "Items awaiting action, by queue",
  labelNames: ["queue"] as const,
  registers: [metricsRegistry],
});

export const tenantPoolUsage = new Gauge({
  name: "meridian_pool_connections_in_use",
  help: "Database connections currently checked out, by facility",
  labelNames: ["facility"] as const,
  registers: [metricsRegistry],
});

/* ----------------------------------------------------------------- endpoint */

/**
 * The scrape endpoint.
 *
 * `Cache-Control: no-store` matters here: a cached `/metrics` makes a dashboard
 * look healthy while the process is not, which is the failure mode a scrape cache
 * should never introduce.
 */
export function metricsRouter(): Router {
  const router = Router();

  router.get(env.METRICS_PATH, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const body = await metricsRegistry.metrics();
      res.setHeader("Content-Type", metricsRegistry.contentType).status(200).send(body);
    } catch (err) {
      // A scrape failure must not look like an empty-but-healthy process.
      res.status(500).type("text/plain").send("metrics unavailable\n");
      throw err;
    }
  });

  return router;
}

/**
 * A bare Express app serving nothing but the scrape endpoint.
 *
 * `server.ts` binds this to `PORT_METRICS` as its own process-level listener. It is
 * deliberately *not* the API app with one route removed: an endpoint reachable on
 * the same port as patient data is reachable by whoever can reach patient data,
 * and the metrics carry tenant labels and process internals.
 */
export function metricsApp(): Express {
  const app = express();
  app.disable("x-powered-by");
  // A proxy in front of a scraper is the usual reason a scrape fails with nothing in
  // the server log; honour the same hop count the API does so `req.ip` is real.
  app.set("trust proxy", env.TRUST_PROXY);
  app.use(metricsRouter());
  return app;
}
