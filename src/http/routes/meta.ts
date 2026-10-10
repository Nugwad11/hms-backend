/**
 * Meta endpoints — deployment introspection.
 *
 * Three endpoints, none of which touch a patient record:
 *
 *   `GET /api/v1/meta/config`  the redacted configuration actually in force
 *   `GET /api/v1/meta/today`  the server's `today` and `now`
 *   `GET /api/v1/meta/limits` the pagination and rate-limit ceilings
 *
 * ## Why `/meta/today` exists
 *
 * `lib/mock-data.ts` hardcodes `"2016-05-04"` in six places (§1.2). A backend that
 * has a real clock is what lets those become `today`. It also means "today" has
 * exactly one definition across every module — a nightly report, a bed-charge
 * sweep, and a dashboard filter must not each compute their own date boundary and
 * disagree at midnight in the facility's timezone.
 *
 * The date is computed in `DEFAULT_TIMEZONE`, not UTC. A hospital in Lagos running
 * the midnight job needs the Lagos calendar day; `new Date().toISOString().slice(0,10)`
 * gives the UTC day, which is the previous date for eight hours of every day.
 */
import { Router } from "express";

import { PAGINATION } from "../../config/constants.js";
import { env, redactedConfig } from "../../config/env.js";
import { authenticate } from "../middleware/authenticate.js";
import { ok } from "../response.js";

export function metaRouter(): Router {
  const router = Router();

  /**
   * The redacted configuration in force.
   *
   * Authenticated because `redactedConfig()` masks secrets but the remaining values
   * still describe the deployment: an internal hostname, a pool size, an S3 bucket
   * name. Useful to an engineer debugging a deployment, not to an anonymous caller
   * enumerating infrastructure.
   */
  router.get("/config", authenticate, (_req, res) => {
    ok(res, {
      ...redactedConfig(),
      // Not from the environment, so not in redactedConfig(): the answers to the
      // three questions an operator always asks first.
      appName: env.APP_NAME,
      version: env.APP_VERSION,
      apiBasePath: env.API_BASE_PATH,
      publicFacilityIds: env.PUBLIC_FACILITY_IDS,
    });
  });

  router.get("/today", (_req, res) => {
    const now = new Date();
    ok(res, {
      /** Calendar date in the facility's timezone, `YYYY-MM-DD`. */
      today: dateInZone(now, env.DEFAULT_TIMEZONE),
      /** Full ISO-8601 UTC instant. Every timestamp on the wire is this shape. */
      now: now.toISOString(),
      /** UTC offset, so a client can render local time without a timezone database. */
      timezone: env.DEFAULT_TIMEZONE,
      utcOffsetMinutes: -now.getTimezoneOffset(),
      currency: env.DEFAULT_CURRENCY,
      country: env.DEFAULT_COUNTRY,
      language: env.DEFAULT_LANGUAGE,
      dialCode: env.DEFAULT_COUNTRY_DIAL_CODE,
    });
  });

  /**
   * The ceilings a client must respect.
   *
   * Published rather than left for the client to guess: a request for `limit=500`
   * is silently clamped to `API_MAX_PAGE_SIZE`, and a client that cannot see the
   * ceiling will paginate one item at a time forever.
   */
  router.get("/limits", (_req, res) => {
    ok(res, {
      pagination: {
        defaultPageSize: PAGINATION.DEFAULT_PAGE_SIZE,
        maxPageSize: PAGINATION.MAX_PAGE_SIZE,
        maxFilterValues: PAGINATION.MAX_FILTER_VALUES,
        cursorParam: PAGINATION.CURSOR_PARAM,
        limitParam: PAGINATION.LIMIT_PARAM,
      },
      rateLimit: {
        windowMs: env.RATE_LIMIT_WINDOW_MS,
        max: env.RATE_LIMIT_MAX,
        authWindowMs: env.RATE_LIMIT_AUTH_WINDOW_MS,
        authMax: env.RATE_LIMIT_AUTH_MAX,
        writeWindowMs: env.RATE_LIMIT_WRITE_WINDOW_MS,
        writeMax: env.RATE_LIMIT_WRITE_MAX,
        searchWindowMs: env.RATE_LIMIT_SEARCH_WINDOW_MS,
        searchMax: env.RATE_LIMIT_SEARCH_MAX,
      },
      uploads: {
        maxBytes: env.UPLOAD_MAX_BYTES,
        allowedMimeTypes: env.UPLOAD_ALLOWED_MIME_TYPES,
      },
      bodyLimit: env.BODY_LIMIT,
      businessHours: {
        start: env.BUSINESS_HOUR_START,
        end: env.BUSINESS_HOUR_END,
        days: env.BUSINESS_DAYS,
        holidays: env.PUBLIC_HOLIDAYS,
      },
    });
  });

  return router;
}

/**
 * The calendar date in an IANA timezone, `YYYY-MM-DD`.
 *
 * Uses `Intl.DateTimeFormat` with `en-CA` because that locale is defined to format
 * as `YYYY-MM-DD`. Assembling the string by hand from `getUTC*` is the classic bug
 * here: it produces the UTC date, not the facility's.
 */
export function dateInZone(at: Date, timeZone: string): string {
  // `en-CA` + the ISO-ish parts is the only combination guaranteed to yield
  // YYYY-MM-DD without pulling in a date library.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

/**
 * The facility's business-hour boundaries for `today`, as UTC instants.
 *
 * The nightly sweep and a booking validator must agree on what "today" means, so
 * this is shared rather than recomputed.
 *
 * An inverted hour range cannot reach here: `env.ts` refuses to start when
 * `BUSINESS_HOUR_END <= BUSINESS_HOUR_START`, so a caller never has to distinguish
 * "the clinic opened before it closed" from "the clinic never opens". What *can* vary
 * is the UTC offset, and that is computed for the specific instant — see `offsetFor`.
 */
export function businessWindowFor(date: Date, timeZone: string): { opensAt: Date; closesAt: Date } {
  const day = dateInZone(date, timeZone);
  const opensAt = new Date(`${day}T${pad(env.BUSINESS_HOUR_START)}:00:00${offsetFor(timeZone, date)}`);
  const closesAt = new Date(`${day}T${pad(env.BUSINESS_HOUR_END)}:00:00${offsetFor(timeZone, date)}`);
  return { opensAt, closesAt };
}

/**
 * The UTC offset for a zone at an instant, as `+HH:MM`.
 *
 * `Intl` cannot format an offset directly, so the zone's own rendering of the hour
 * is used and compared against UTC. DST is handled because the offset is computed
 * for the specific instant rather than read from configuration.
 */
function offsetFor(timeZone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "longOffset",
  }).formatToParts(at);
  const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT+00:00";
  // `longOffset` yields "GMT", "GMT+01:00", or "GMT-05:00".
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name);
  if (!match) return "+00:00";
  return `${match[1] ?? "+"}${match[2] ?? "00"}:${match[3] ?? "00"}`;
}

function pad(hour: number): string {
  return String(hour).padStart(2, "0");
}
