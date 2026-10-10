/**
 * Structured logging.
 *
 * pino over winston: 5x faster, native transports, first-class redaction.
 * Logs are JSON in every environment except when LOG_PRETTY=true (development).
 */
import pino, { type Logger } from "pino";
import { env } from "./env.js";

const redactPaths = [
  "req.headers.authorization",
  "req.headers.cookie",
  "res.headers['set-cookie']",
  "headers.authorization",
  "headers.cookie",
  ...env.LOG_REDACT_PATHS,
].map((p) => p.split(",")[0]?.trim() ?? p);

export const logger: Logger = pino({
  level: env.LOG_LEVEL,
  base: {
    service: env.OTEL_SERVICE_NAME,
    env: env.NODE_ENV,
    version: env.APP_VERSION,
  },
  redact: { paths: redactPaths, censor: "[redacted]" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  ...(env.LOG_PRETTY
    ? {
        transport: {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "HH:MM:ss.l", ignore: "pid,hostname,service" },
        },
      }
    : {}),
});

/** Root logger with request-scoped fields, bound by pino-http. */
export type RequestLogger = Logger;

/** Discards everything — used by tests that assert on output. */
export const silentLogger: Logger = pino({ level: "silent" });