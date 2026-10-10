/**
 * `/api/v1/meta/*` — deployment introspection.
 *
 * The interesting part of this file is not the endpoints; it is `dateInZone`. A
 * hospital computing "today" in UTC is wrong for part of every single day, and the
 * wrongness is invisible in a test written in UTC. So the suite is built around
 * instants whose *local* date differs from their UTC date, in both directions, and
 * around a DST transition where the UTC offset changes under the same rule.
 */
import express, { type Express } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { PAGINATION } from "../../config/constants.js";
import { env } from "../../config/env.js";
import { businessWindowFor, dateInZone, metaRouter } from "./meta.js";
import { errorHandler } from "../middleware/error-handler.js";
import { notFoundHandler } from "../middleware/not-found.js";
import { data, problem } from "../../test-support/http.js";

/** The body of `/meta/today`. */
interface Today {
  today: string;
  now: string;
  timezone: string;
  utcOffsetMinutes: number;
  currency: string;
  country: string;
  language: string;
  dialCode: string;
}

function metaApp(): Express {
  const app = express();
  app.use("/api/v1/meta", metaRouter());
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

/** The UTC hour of an instant, `0`–`23`. */
function utcHour(at: Date): number {
  return Number(at.toISOString().slice(11, 13));
}

/* -------------------------------------------------------------- dateInZone */

describe("dateInZone", () => {
  it("returns the facility's calendar date, not the UTC one", () => {
    // 23:30 UTC is already the next morning in Lagos (+01). A server that sliced the
    // ISO string would hand a ward round the wrong date for an hour every night.
    expect(dateInZone(new Date("2016-05-04T23:30:00Z"), "Africa/Lagos")).toBe("2016-05-05");
  });

  it("returns the previous date in a western zone", () => {
    // 02:00 UTC is still the previous evening in New York (-04 in May).
    expect(dateInZone(new Date("2016-05-04T02:00:00Z"), "America/New_York")).toBe("2016-05-03");
  });

  it("agrees with UTC when the zone is UTC", () => {
    expect(dateInZone(new Date("2016-05-04T12:00:00Z"), "UTC")).toBe("2016-05-04");
  });

  it("always produces a bare `YYYY-MM-DD`, whatever the zone", () => {
    // `en-CA` is defined to order the fields year-month-day. Assembling the string by
    // hand is where `2016-5-4` and `05/04/2016` come from.
    for (const zone of ["UTC", "Africa/Lagos", "America/New_York", "Asia/Kolkata", "Pacific/Kiritimati"]) {
      expect(dateInZone(new Date("2016-05-04T12:00:00Z"), zone)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("uses the offset in force before a spring-forward transition", () => {
    // New York moved to -04 on 2016-03-13 at 07:00 UTC. Before that it was -05, so
    // 06:30 UTC is still 01:30 on the 13th locally — the same date, one hour earlier.
    expect(dateInZone(new Date("2016-03-13T06:30:00Z"), "America/New_York")).toBe("2016-03-13");
  });

  it("uses the offset in force after a fall-back transition", () => {
    // 03:00 UTC on 2016-11-06 is 23:00 on the 5th in New York (-04 before the change,
    // -05 after). A zone whose offset was read from configuration rather than from the
    // instant would get the 6th.
    expect(dateInZone(new Date("2016-11-06T03:00:00Z"), "America/New_York")).toBe("2016-11-05");
  });

  it("keeps the date stable across the exact moment a zone changes offset", () => {
    // A minute either side of the transition, which is where an off-by-one-hour
    // implementation of the offset would put these on different days.
    const before = dateInZone(new Date("2016-11-06T05:30:00Z"), "America/New_York");
    const after = dateInZone(new Date("2016-11-06T06:30:00Z"), "America/New_York");
    expect(before).toBe("2016-11-06");
    expect(after).toBe("2016-11-06");
  });

  it("handles the two extreme offsets without wrapping the year", () => {
    // +14 and -11: an implementation that added the offset to the UTC date arithmetic
    // instead of formatting in the zone gets these wrong by a day.
    expect(dateInZone(new Date("2016-01-01T00:30:00Z"), "Pacific/Kiritimati")).toBe("2016-01-01");
    expect(dateInZone(new Date("2015-12-31T23:30:00Z"), "Pacific/Midway")).toBe("2015-12-31");
  });
});

/* -------------------------------------------------------- businessWindowFor */

describe("businessWindowFor", () => {
  it("returns an instant that reads back as the configured opening hour locally", () => {
    const { opensAt } = businessWindowFor(new Date("2016-05-04T12:00:00Z"), "Africa/Lagos");
    // Round-tripping through the zone is the assertion: the instant is right if and
    // only if formatting it in the facility's timezone gives the configured hour.
    expect(Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hour12: false }).format(opensAt))).toBe(
      env.BUSINESS_HOUR_START,
    );
  });

  it("puts the opening hour before the closing hour", () => {
    const { opensAt, closesAt } = businessWindowFor(new Date("2016-05-04T12:00:00Z"), "Africa/Lagos");
    expect(closesAt.getTime()).toBeGreaterThan(opensAt.getTime());
  });

  it("computes the UTC offset for the specific instant, not for the zone today", () => {
    // New York is -05 in January and -04 in July. The configured local opening hour is
    // the same in both, so the two openings must land one hour apart in UTC. An offset
    // read from configuration — or from the current date — would put both in the same
    // UTC hour for half the year, and the nightly sweep would run an hour off.
    const winter = businessWindowFor(new Date("2016-01-15T12:00:00Z"), "America/New_York");
    const summer = businessWindowFor(new Date("2016-07-15T12:00:00Z"), "America/New_York");
    expect(utcHour(winter.opensAt)).toBe((utcHour(summer.opensAt) + 1) % 24);
  });

  it("opens at the configured local hour in both seasons", () => {
    // Guards the assertion above: if the two openings were an hour apart because the
    // code had shifted one of them, the offset test would still pass.
    const localHour = (at: Date): number =>
      Number(
        new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", hour12: false }).format(
          at,
        ),
      );
    expect(localHour(businessWindowFor(new Date("2016-01-15T12:00:00Z"), "America/New_York").opensAt)).toBe(
      env.BUSINESS_HOUR_START,
    );
    expect(localHour(businessWindowFor(new Date("2016-07-15T12:00:00Z"), "America/New_York").opensAt)).toBe(
      env.BUSINESS_HOUR_START,
    );
  });

  it("lands both boundaries on the same local calendar day", () => {
    const at = new Date("2016-05-04T12:00:00Z");
    const { opensAt, closesAt } = businessWindowFor(at, "Africa/Lagos");
    expect(dateInZone(opensAt, "Africa/Lagos")).toBe("2016-05-04");
    expect(dateInZone(closesAt, "Africa/Lagos")).toBe("2016-05-04");
  });

  it("uses the facility's local date, not the UTC date, when the two differ", () => {
    // 23:30 UTC on the 4th is the 5th in Lagos, so both boundaries belong to the 5th.
    const { opensAt, closesAt } = businessWindowFor(new Date("2016-05-04T23:30:00Z"), "Africa/Lagos");
    expect(dateInZone(opensAt, "Africa/Lagos")).toBe("2016-05-05");
    expect(dateInZone(closesAt, "Africa/Lagos")).toBe("2016-05-05");
  });
});

/* ------------------------------------------------------------- /meta/today */

describe("GET /api/v1/meta/today", () => {
  it("answers the date, the instant, and the zone they are both in", async () => {
    const response = await request(metaApp()).get("/api/v1/meta/today");
    expect(response.status).toBe(200);
    const today = data<Today>(response);
    expect(today.timezone).toBe(env.DEFAULT_TIMEZONE);
    expect(today.today).toBe(dateInZone(new Date(today.now), env.DEFAULT_TIMEZONE));
    expect(today.now).toBe(new Date(today.now).toISOString());
  });

  it("reports the facility's locale and currency", async () => {
    // `lib/mock-data.ts` hardcodes these in six places (§1.2). One endpoint is what lets
    // them become real, and a frontend needs them before it can format any screen.
    const today = data<Today>(await request(metaApp()).get("/api/v1/meta/today"));
    expect(today.currency).toBe(env.DEFAULT_CURRENCY);
    expect(today.country).toBe(env.DEFAULT_COUNTRY);
    expect(today.language).toBe(env.DEFAULT_LANGUAGE);
    expect(today.dialCode).toBe(env.DEFAULT_COUNTRY_DIAL_CODE);
  });

  it("reports the UTC offset in minutes, so a client needs no timezone database", async () => {
    const today = data<Today>(await request(metaApp()).get("/api/v1/meta/today"));
    expect(today.utcOffsetMinutes).toBe(-new Date(today.now).getTimezoneOffset());
  });
});

/* ------------------------------------------------------------ /meta/limits */

describe("GET /api/v1/meta/limits", () => {
  it("publishes the pagination ceilings a client would otherwise guess at", async () => {
    // A request for `limit=500` is silently clamped, and a client that cannot see the
    // ceiling will paginate one item at a time forever.
    const response = await request(metaApp()).get("/api/v1/meta/limits");
    const limits = data<{ pagination: Record<string, unknown> }>(response).pagination;
    expect(limits).toMatchObject({
      defaultPageSize: PAGINATION.DEFAULT_PAGE_SIZE,
      maxPageSize: PAGINATION.MAX_PAGE_SIZE,
      maxFilterValues: PAGINATION.MAX_FILTER_VALUES,
      cursorParam: PAGINATION.CURSOR_PARAM,
      limitParam: PAGINATION.LIMIT_PARAM,
    });
  });

  it("publishes the rate-limit windows, which are otherwise invisible", async () => {
    const limits = data<{ rateLimit: Record<string, number> }>(
      await request(metaApp()).get("/api/v1/meta/limits"),
    ).rateLimit;
    expect(limits["windowMs"]).toBe(env.RATE_LIMIT_WINDOW_MS);
    expect(limits["authMax"]).toBe(env.RATE_LIMIT_AUTH_MAX);
    expect(limits["writeMax"]).toBe(env.RATE_LIMIT_WRITE_MAX);
    expect(limits["searchMax"]).toBe(env.RATE_LIMIT_SEARCH_MAX);
  });

  it("publishes the upload and body ceilings", async () => {
    const limits = data<{ uploads: { maxBytes: number }; bodyLimit: string }>(
      await request(metaApp()).get("/api/v1/meta/limits"),
    );
    expect(limits.uploads.maxBytes).toBe(env.UPLOAD_MAX_BYTES);
    expect(limits.bodyLimit).toBe(env.BODY_LIMIT);
  });
});

/* ------------------------------------------------------------ /meta/config */

describe("GET /api/v1/meta/config", () => {
  it("refuses an anonymous caller", async () => {
    // `redactedConfig()` masks secrets, but the remaining values still describe the
    // deployment: an internal hostname, a pool size, a bucket name. Useful to an
    // engineer debugging a deployment, not to a caller enumerating infrastructure.
    const response = await request(metaApp()).get("/api/v1/meta/config");
    expect(response.status).toBe(401);
    expect(problem(response).code).toBe("unauthorized");
  });

  it("answers 401 as problem+json, not as an HTML error page", async () => {
    const response = await request(metaApp()).get("/api/v1/meta/config");
    expect(response.headers["content-type"]).toContain("application/problem+json");
  });
});