/**
 * Date and time helpers.
 *
 * §0.2 — every timestamp on the wire is timezone-aware `timestamptz`, serialised
 * as ISO-8601 UTC. The facility's local timezone is a display concern only, so
 * the helpers here are deliberately explicit about which zone they mean.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/* ----------------------------------------------------------- formatting */

/** `Date` → `2016-05-04T09:42:00.000Z`. Always UTC, always millisecond precision. */
export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/** `Date` → `2016-05-04` in UTC. Used for the business "today" key. */
export function toDateKey(value: Date | string = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

export function isValidDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

/* ------------------------------------------------------------- arithmetic */

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * MINUTE);
}

export function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * HOUR);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY);
}

export function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}

export function differenceInMinutes(later: Date, earlier: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / MINUTE);
}

export function differenceInHours(later: Date, earlier: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / HOUR);
}

export function differenceInDays(later: Date, earlier: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / DAY);
}

export function differenceInSeconds(later: Date, earlier: Date): number {
  return Math.floor((later.getTime() - earlier.getTime()) / 1000);
}

/** Whole calendar days between two instants, counted in the facility timezone. */
export function differenceInCalendarDays(later: Date, earlier: Date, timezone = "UTC"): number {
  const a = startOfDayInZone(later, timezone);
  const b = startOfDayInZone(earlier, timezone);
  return Math.round((a.getTime() - b.getTime()) / DAY);
}

/* ------------------------------------------------------------ boundaries */

export function startOfDay(date: Date = new Date()): Date {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

export function endOfDay(date: Date = new Date()): Date {
  const d = startOfDay(date);
  return addDays(d, 1);
}

/**
 * Local midnight in `timezone`, expressed as a UTC instant.
 * Implemented with `Intl` so there is no dependency on a date library.
 */
export function startOfDayInZone(date: Date, timezone: string): Date {
  const key = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const [y, m, d] = key.split("-").map((n) => Number.parseInt(n, 10));
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** The last millisecond of the local day containing `date`. */
export function endOfDayInZone(date: Date, timezone: string): Date {
  return addDays(startOfDayInZone(date, timezone), 1);
}

/** 0 = Sunday … 6 = Saturday, in the facility timezone. */
export function dayOfWeekInZone(date: Date, timezone = "UTC"): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short" }).format(date);
  const order = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const index = order.indexOf(name);
  return index === -1 ? 0 : index;
}

/** `YYYY-MM-DD` list of local dates covering `[from, to]`, inclusive. */
export function eachDay(from: Date, to: Date, timezone = "UTC"): string[] {
  const out: string[] = [];
  let cursor = startOfDayInZone(from, timezone);
  const limit = startOfDayInZone(to, timezone);
  while (cursor.getTime() <= limit.getTime()) {
    out.push(toDateKey(cursor));
    cursor = addDays(cursor, 1);
  }
  return out;
}

/* ------------------------------------------------------------ predicates */

export const isPast = (date: Date, now: Date = new Date()): boolean => date.getTime() < now.getTime();
export const isFuture = (date: Date, now: Date = new Date()): boolean => date.getTime() > now.getTime();
export const isWithin = (date: Date, from: Date, to: Date): boolean =>
  date.getTime() >= from.getTime() && date.getTime() < to.getTime();

/** True when `date` is older than `minutes`, i.e. the reading is stale. */
export function isStale(date: Date, minutes: number, now: Date = new Date()): boolean {
  return now.getTime() - date.getTime() > minutes * MINUTE;
}

/* ------------------------------------------------------------- durations */

/** `96` → `"1h 36m"`, `45` → `"45m"`. For display only. */
export function humaniseMinutes(totalMinutes: number): string {
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

/* --------------------------------------------------------------- parsing */

export { MINUTE, HOUR, DAY };