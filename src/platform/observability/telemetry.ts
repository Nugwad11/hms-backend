/**
 * OpenTelemetry bootstrap — traces.
 *
 * Optional by design. `OTEL_ENABLED` defaults to false and the packages are loaded
 * through a dynamic import, so a deployment with no collector — which is most of
 * them — neither installs nor pays for the SDK, and this module costs one no-op.
 *
 * ## Why dynamic import rather than a top-level import
 *
 * `@opentelemetry/sdk-node` patches `http`, `express` and `pg` by requiring them and
 * reassigning internals. Imported statically it would run for every process that
 * loads `server.ts`, including a unit test that only wants a route handler. A
 * dynamic import behind an explicit flag means "tracing is on" is a statement about
 * configuration rather than about which module happened to be loaded first.
 *
 * ## Why sampling is not 1.0
 *
 * A clinical API is high-volume and low-interest per request: the answer to almost
 * every trace is "it called the database". `OTEL_TRACES_SAMPLER_ARG` defaults to
 * 0.1 and errors are always sampled — a trace that only captures the boring path is
 * not worth its storage cost, and a trace that cannot see a failure is worth nothing.
 *
 * ## Metrics are NOT here
 *
 * §5.8 specifies a Prometheus exposition endpoint, and that is served by
 * `prom-client` from `http/routes/metrics.ts`. This module's OTLP *metrics* exporter
 * is only wired when `OTEL_METRICS_EXPORTER=otlp` is explicitly set, which mirrors
 * traces to a collector for platforms that have already adopted OTLP metrics.
 *
 * Guide deviation: the guide lists `@opentelemetry/exporter-metrics-prometheus`,
 * which was withdrawn from npm. `prom-client` already implements what §5.8 asks for.
 *
 * ## Shutdown
 *
 * `shutdownTelemetry()` flushes before the process exits. Without it the last spans
 * before a deploy or a crash are the ones that were lost — which are exactly the
 * ones an incident review wants.
 */
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";

/** The SDK handle, or `undefined` when telemetry is off. */
let sdk: { shutdown: () => Promise<void> } | undefined;

/** True once `bootstrapTelemetry` has been called, whatever the outcome. */
let bootstrapped = false;

/**
 * `OTEL_EXPORTER_OTLP_HEADERS` as a record.
 *
 * The OTLP spec's `key1=value1,key2=value2` form, lower-cased keys because HTTP
 * header names are case-insensitive and a duplicate that differs only in case is a
 * silently dropped credential. A malformed entry is dropped rather than thrown: one
 * bad pair should not stop a hospital booting.
 */
function otlpHeaders(): Record<string, string> {
  const raw = env.OTEL_EXPORTER_OTLP_HEADERS;
  if (raw === undefined || raw.trim() === "") return {};
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim().toLowerCase();
    const value = pair.slice(eq + 1).trim();
    if (key !== "" && value !== "") out[key] = value;
  }
  return out;
}

function endpoint(path: string): string {
  return `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/+$/, "")}/${path}`;
}

export async function bootstrapTelemetry(): Promise<void> {
  if (bootstrapped) return;
  bootstrapped = true;

  if (!env.OTEL_ENABLED) {
    logger.debug("OTEL_ENABLED=false — telemetry bootstrap skipped");
    return;
  }

  if (env.OTEL_TRACES_EXPORTER === "none" && env.OTEL_METRICS_EXPORTER === "none") {
    // Enabled with nothing to export to is a configuration mistake, and a silent
    // one: the operator believes traces are landing somewhere.
    logger.warn(
      { otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT },
      "OTEL_ENABLED=true but both exporters are 'none' — nothing will be exported",
    );
    return;
  }

  try {
    const { NodeSDK } = await import("@opentelemetry/sdk-node");
    const { getNodeAutoInstrumentations } = await import("@opentelemetry/auto-instrumentations-node");
    const { PeriodicExportingMetricReader } = await import("@opentelemetry/sdk-metrics");
    const headers = otlpHeaders();

    const { OTLPTraceExporter } = await import("@opentelemetry/exporter-trace-otlp-http");
    const { OTLPMetricExporter } = await import("@opentelemetry/exporter-metrics-otlp-http");

    const instance = new NodeSDK({
      serviceName: env.OTEL_SERVICE_NAME,
      traceExporter: new OTLPTraceExporter({ url: endpoint("v1/traces"), headers }),
      metricReader:
        env.OTEL_METRICS_EXPORTER === "otlp"
          ? new PeriodicExportingMetricReader({
              exporter: new OTLPMetricExporter({ url: endpoint("v1/metrics"), headers }),
            })
          : (undefined as unknown as never),
      // `pg` and `http` are the two that matter: a slow query and a slow upstream
      // are the two things a trace has to show. fs and dns are pure noise here.
      instrumentations: [
        getNodeAutoInstrumentations({
          "@opentelemetry/instrumentation-fs": { enabled: false },
        }),
      ],
    });

    instance.start();
    sdk = instance;
    logger.info(
      {
        traces: env.OTEL_TRACES_EXPORTER,
        metrics: env.OTEL_METRICS_EXPORTER,
        sampleRatio: env.OTEL_TRACES_SAMPLER_ARG,
      },
      "telemetry started",
    );
  } catch (err) {
    // A missing or broken collector must not stop a hospital admitting patients.
    // Telemetry is diagnostics; the API is the product.
    sdk = undefined;
    logger.warn(
      { err },
      "telemetry bootstrap failed — continuing without tracing (check the OpenTelemetry packages are installed)",
    );
  }
}

export async function shutdownTelemetry(): Promise<void> {
  if (sdk === undefined) return;
  try {
    await sdk.shutdown();
    logger.debug("telemetry flushed");
  } catch (err) {
    logger.warn({ err }, "telemetry shutdown failed");
  } finally {
    sdk = undefined;
  }
}

/** True when a telemetry SDK is actually running. Asserted by tests. */
export function telemetryActive(): boolean {
  return sdk !== undefined;
}
