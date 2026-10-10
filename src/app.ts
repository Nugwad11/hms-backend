/**
 * Express application assembly.
 *
 * Deliberately separate from `server.ts` and deliberately free of `listen()`.
 * This file's only job is to turn middleware into a request handler; binding a
 * port is a process concern. That split is what lets a test do
 * `request(createApp())` with no socket, no port, and no teardown — which is the
 * only reason the HTTP layer is testable at all.
 *
 * ## Middleware order
 *
 * The order is the design. Read it as a pipeline:
 *
 * ```
 *   trust proxy            so req.ip is the client, not the proxy
 *   requestContext         ALS scope + request id — must exist before anything
 *     │                     that can query, or the query throws
 *     ├── auditContext     provenance, captured once, before it can change
 *     ├── instrumentation  counts the request; tags the route for the log below
 *     ├── requestLogger    one line per request, tagged with the route
 *     ├── attachOutcome    duration + status on the context
 *     ├── cors / helmet    before any body is parsed or any response is written
 *     ├── bodyParsers      limit + content type enforced at the edge
 *     ├── cookieParser     needed by `authenticate`'s cookie fallback
 *     ├── hostGuard        refuse a `Host` this deployment does not answer for
 *     ├── globalRateLimit  backstop, before any route work
 *     │
 *     ├── health / readiness / metrics    process endpoints, root-mounted
 *     ├── rootRouter()                    the versioned API
 *     │
 *     ├── notFoundFor(rootRouter)         404 / 405 with Allow
 *     └── errorHandler                    every failure, problem+json
 * ```
 *
 * Two of those placements are load-bearing rather than conventional:
 *
 * - **`instrumentation` before `requestLogger`.** Node runs `finish` listeners in
 *   registration order, and `pino-http` reads the route tag when it writes its
 *   line. Reversed, every access log would say `unmatched`.
 * - **`notFoundHandler` before `errorHandler`.** It produces the *same*
 *   `NotFoundError` a deep module would, so an unmatched URL and a missing row are
 *   one shape and one status. Mounted after the error handler it would never run,
 *   because the error handler already ended the response.
 */
import express, { type Express } from "express";

import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import { auditContext } from "./http/middleware/audit.js";
import { errorHandler } from "./http/middleware/error-handler.js";
import { instrumentation } from "./http/middleware/instrumentation.js";
import { notFoundHandler } from "./http/middleware/not-found.js";
import { globalRateLimit } from "./http/middleware/rate-limit.js";
import { requestContext } from "./http/middleware/request-context.js";
import { attachOutcome, requestLogger } from "./http/middleware/request-logger.js";
import {
  bodyParsers,
  cookieMiddleware,
  corsMiddleware,
  helmetMiddleware,
  hostGuard,
  trustProxy,
} from "./http/middleware/security.js";
import { healthRouter, standardReadinessRouter } from "./http/routes/health.js";
import { rootRouter } from "./http/router.js";

/**
 * Builds the application.
 *
 * Exported as a factory rather than a singleton so a test can build one with its
 * own probe set (`readinessRouter`) and get a process-clean instance each time.
 */
export function createApp(): Express {
  const app = express();

  // Must precede everything that reads `req.ip`, `req.protocol` or `req.hostname`.
  trustProxy(app);

  // Turn off Express's own 404 and error output; `notFoundFor` and `errorHandler`
  // produce the API's shapes instead. `x-powered-by` tells an attacker the stack.
  app.set("x-powered-by", false);
  // Query strings are arrays when a key repeats (`?status=A&status=B`). Nested
  // objects are not parsed at all (`?a[b]=c` is the string key `a[b]`), which is
  // what keeps the query parser out of prototype-pollution territory.
  app.set("query parser", "simple");

  /* --------------------------------------------------------------- context */

  // Every middleware below is the handler itself, not a factory — see the rule at
  // the top of `http/middleware/security.ts`. `app.use(attachOutcome)` (missing the
  // parentheses) typechecks, lints, and hangs every request forever; the assembled
  // app test is the only thing that catches it, which is why this file has one.
  app.use(requestContext);
  app.use(auditContext);
  app.use(instrumentation);
  app.use(requestLogger);
  app.use(attachOutcome);

  /* --------------------------------------------------------------- security */

  app.use(corsMiddleware);
  app.use(helmetMiddleware);
  app.use(...bodyParsers());
  app.use(cookieMiddleware);
  app.use(hostGuard);

  /* ----------------------------------------------------------- rate limiting */

  app.use(globalRateLimit);

  /* ------------------------------------------------- process endpoints (§5.8) */

  // Deliberately NOT `/metrics`: §5.8 keeps the scrape endpoint on its own port so a
  // network policy can expose scraping internally and nothing else. These two are
  // here because a load balancer probes them on the API port, and `/metrics` is not
  // something a load balancer ever probes.
  app.use(healthRouter());
  app.use(standardReadinessRouter());

  /* ----------------------------------------------------------- the versioned API */

  app.use(env.API_BASE_PATH, rootRouter());

  /* ------------------------------------------------------------- terminal */

  // 404/405, then every failure. The order matters: the error handler ends the
  // response, so anything mounted after it would only run on requests that produced
  // no error at all.
  app.use(notFoundHandler);
  app.use(errorHandler);

  logger.debug({ basePath: env.API_BASE_PATH }, "express application assembled");

  return app;
}
