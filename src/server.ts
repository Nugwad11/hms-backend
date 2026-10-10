/**
 * Process entry point.
 *
 * `telemetry → app → listen → serve until told to stop`. Nothing here builds an
 * Express app; `app.ts` does that. This file owns the four things that only exist
 * in a running process:
 *
 *   1. telemetry bootstrap (traces/metrics exporters, when configured)
 *   2. binding two ports — the API and the metrics scraper
 *   3. the §5.7 startup banner
 *   4. a graceful shutdown that drains before it closes
 *
 * ## Why two ports
 *
 * The API port is reachable by the frontend and therefore by anything that can
 * reach the frontend. The metrics port exposes process internals and tenant labels
 * and is reachable by Prometheus. One port means either the metrics are public or
 * the API is not, and neither is acceptable.
 *
 * ## Why the banner goes to stdout, not the log
 *
 * `redactedConfig()` is how an operator confirms which configuration a deployed
 * instance actually loaded. That question gets asked at 03:00 during an incident,
 * by someone with only a PM2 log to hand. A single structured line is greppable;
 * a pretty-printed block in a log file is not.
 *
 * ## The shutdown contract
 *
 *   SIGTERM/SIGINT
 *     → stop accepting new connections        (server.close)
 *     → wait SHUTDOWN_DRAIN_MS for in-flight requests to finish naturally
 *     → destroy whatever sockets remain, hard
 *     → close the database pool
 *     → exit
 *
 * The hard `destroy()` after the drain is deliberate. Without it, one request that
 * hangs — a socket with no timeout, a client that opened a keep-alive connection
 * and went to sleep — keeps the process alive forever and PM2 escalates to SIGKILL,
 * which drops in-flight clinical writes with no chance to roll back.
 */
import { createServer, type Server } from "node:http";

import { createApp } from "./app.js";
import { env, isProduction, redactedConfig } from "./config/env.js";
import { logger } from "./config/logger.js";
import { bootstrapTelemetry, shutdownTelemetry } from "./platform/observability/telemetry.js";
import { connectDatabase, disconnectDatabase } from "./platform/db/prisma.js";
import { collectProcessMetrics, metricsApp } from "./http/routes/metrics.js";

/** Resolves when every open connection has closed, or when `ms` has elapsed. */
function drain(server: Server, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (clean: boolean): void => {
      if (settled) return;
      settled = true;
      server.off("close", onClose);
      resolve(clean);
    };
    const onClose = (): void => finish(true);

    server.once("close", onClose);
    server.close(() => finish(true));

    // `closeAllConnections` is the escape hatch. `closeIdleConnections` alone would
    // leave keep-alive sockets that a sleeping browser still holds open.
    if (ms > 0) setTimeout(() => finish(false), ms).unref();
    else server.closeAllConnections();
  });
}

/** Destroys any socket still open, so the process can actually exit. */
function forceClose(server: Server): void {
  server.closeAllConnections();
}

/** The metrics server. Separate app, separate port, nothing but the scrape endpoint. */
function createMetricsServer(): Server {
  return createServer(metricsApp());
}

async function main(): Promise<void> {
  /* ------------------------------------------------------------- telemetry */

  await bootstrapTelemetry();

  /* ------------------------------------------------------------------ app */

  const app = createApp();
  collectProcessMetrics();

  // Fail fast on a database this process cannot reach. The alternative — starting,
  // passing a liveness probe, and failing every real request — produces an
  // instance that looks healthy in the load balancer while serving nothing.
  await connectDatabase();

  /* ---------------------------------------------------------------- ports */

  const server = createServer(app);
  const metricsServer = createMetricsServer();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    metricsServer.once("error", reject);
    server.listen(env.PORT, env.HOST, resolve);
    metricsServer.listen(env.PORT_METRICS, env.HOST, () => {
      metricsServer.off("error", reject);
      resolve();
    });
  });

  /* --------------------------------------------------------- the §5.7 banner */

  // Printed once, to stdout, as one line of JSON — see the file header.
  process.stdout.write(
    `${JSON.stringify({
      event: "startup",
      service: env.APP_NAME,
      version: env.APP_VERSION,
      env: env.NODE_ENV,
      host: env.HOST,
      port: env.PORT,
      metricsPort: env.PORT_METRICS,
      apiBasePath: env.API_BASE_PATH,
      health: env.HEALTHCHECK_PATH,
      ready: env.READINESS_PATH,
      metrics: env.METRICS_PATH,
      pid: process.pid,
      node: process.version,
      config: redactedConfig(),
    })}\n`,
  );

  logger.info(
    { port: env.PORT, metricsPort: env.PORT_METRICS, basePath: env.API_BASE_PATH },
    "Meridian HMS backend listening",
  );

  // PM2 waits for this before considering the process up. Without it, PM2's
  // readiness — and any `wait_ready` health check — fires before the port is bound.
  process.send?.("ready");

  /* ------------------------------------------------------------- shutdown */

  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    // A second Ctrl-C is a person who has read this comment. Do not wait politely.
    if (shuttingDown) {
      logger.warn({ signal }, "second shutdown signal — exiting immediately");
      forceClose(server);
      forceClose(metricsServer);
      process.exit(1);
    }
    shuttingDown = true;

    logger.info({ signal, drainMs: env.SHUTDOWN_DRAIN_MS }, "shutting down");

    // The metrics endpoint goes first: a scrape arriving mid-shutdown would see a
    // half-torn-down process and report a false blip.
    await drain(metricsServer, 0);

    const clean = await drain(server, env.SHUTDOWN_DRAIN_MS);
    if (!clean) {
      logger.warn({ remaining: "forcing" }, "drain timed out — closing in-flight connections");
      forceClose(server);
    }

    // Order matters: the pool closes after the last request that could use it.
    await disconnectDatabase();
    await shutdownTelemetry();

    logger.info({ signal, clean }, "shutdown complete");
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  /**
   * An unhandled rejection or uncaught exception leaves the process in an unknown
   * state — possibly holding a half-applied transaction. The only safe response is
   * to log it and exit, and let the supervisor restart a process that is
   * definitely clean.
   */
  process.on("unhandledRejection", (reason) => {
    logger.fatal({ err: reason }, "unhandled rejection — exiting");
    void shutdown("unhandledRejection");
  });
  process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "uncaught exception — exiting");
    void shutdown("uncaughtException");
  });

  if (!isProduction) {
    logger.debug(
      { basePath: env.API_BASE_PATH },
      "development mode: request logging is pretty-printed, HSTS is off",
    );
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, "startup failed");
  process.exit(1);
});
