/**
 * Identifiers — ADR-004.
 *
 *  - Internal primary keys are UUIDv7 (time-ordered, so B-tree inserts stay local).
 *  - Business-facing identifiers are human-readable, uniquely constrained per
 *    facility, and allocated from an atomic counter.
 *
 * The counter itself lives in the database (`id_counters`, §6) — this module only
 * formats a number once the row has been incremented.
 */
import { v7 as uuidv7 } from "uuid";
import { ID_SERIES, PA_CODE_LENGTH, type IdSeries, type IdSeriesKey } from "../config/constants.js";
import { BadRequestError } from "../platform/errors/index.js";
import { toDateKey } from "./datetime.js";

/** Internal primary key. */
export type Uuid = string;

/** Human-readable business identifier, e.g. `EMR/16/05/0001`. */
export type BusinessId = string;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;


export function newId(): Uuid {
  return uuidv7();
}

export function isUuid(value: unknown): value is Uuid {
  return typeof value === "string" && UUID_RE.test(value);
}

/** Swappable for a fixed clock in tests so IDs are reproducible. */
export type Clock = () => Date;
let clock: Clock = () => new Date();

/** Test hook. Returns the previous clock. */
export function setClock(next: Clock): Clock {
  const previous = clock;
  clock = next;
  return previous;
}

/* --------------------------------------------------- series formatting */

/**
 * Formats a business identifier from a series pattern.
 *
 * Tokens: `{YY}` 2-digit year, `{MM}` 2-digit month, `{DD}` 2-digit day,
 * `{N…}` zero-padded sequence of the specified width.
 *
 *   formatBusinessId(ID_SERIES.IMAGING_REQUEST, date, 3)
 *     → "SC16/05/04/0003"
 */
export function formatBusinessId(series: IdSeries, at: Date, sequence: number): BusinessId {
  if (!Number.isInteger(sequence) || sequence < 0) {
    throw new BadRequestError("A business ID sequence must be a non-negative integer.");
  }

  const iso = at.toISOString();
  const yy = iso.slice(2, 4);
  const mm = iso.slice(5, 7);
  const dd = iso.slice(8, 10);

  // `{NNNN}` — exactly the series width. Longer runs are a literal count of zeros.
  const token = "{" + "N".repeat(series.width) + "}";
  return series.pattern
    .replaceAll("{YY}", yy)
    .replaceAll("{MM}", mm)
    .replaceAll("{DD}", dd)
    .replace(token, String(sequence).padStart(series.width, "0"));
}

/** Convenience wrapper keyed by the registry. */
export function formatId(key: IdSeriesKey, at: Date, sequence: number): BusinessId {
  return formatBusinessId(ID_SERIES[key], at, sequence);
}

/* ---------------------------------------------------------- PA codes */

/**
 * Pre-authorisation code: `PA/<insurerCode>/NNNNNN`.
 * The insurer code is whatever the insurer's own code is, so it is sanitised
 * rather than length-constrained.
 */
export function formatPaCode(insurerCode: string, sequence: number): BusinessId {
  const cleaned = insurerCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (cleaned.length === 0) {
    throw new BadRequestError("An insurer code is required to build a PA code.");
  }
  return `PA/${cleaned}/${String(sequence).padStart(PA_CODE_LENGTH, "0")}`;
}

/* --------------------------------------------------------- recognition */

/**
 * Which series does this business ID belong to?
 *
 * Patterns are matched structurally, because the prefix alone is ambiguous
 * (`RQ…` vs `RX…`, and `SC…` embeds a date). Returns `null` when unrecognised.
 */
export function detectSeries(value: string): IdSeriesKey | null {
  const for_: Record<string, IdSeries> = ID_SERIES;
  for (const [key, series] of Object.entries(for_)) {
    const regex = patternToRegExp(series.pattern, series.width);
    if (regex.test(value)) return key as IdSeriesKey;
  }
  return null;
}

function patternToRegExp(pattern: string, width: number): RegExp {
  const body = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, (ch) => (ch === "/" ? "/" : `\\${ch}`))
    .replace(/\\\{N+\}/g, String.raw`\d{${width}}`)
    .replace(/\\\{YY\}/g, String.raw`\d{2}`)
    .replace(/\\\{MM\}/g, String.raw`\d{2}`)
    .replace(/\\\{DD\}/g, String.raw`\d{2}`);
  return new RegExp(`^${body}$`);
}

export function isBusinessId(value: string): boolean {
  return detectSeries(value) !== null;
}

/* ------------------------------------------------------- bed labels */

/** Bed labels are the ward prefix plus two digits: `MW-01`, `HDU-01`. */
export function formatBedLabel(wardPrefix: string, bedNumber: number): string {
  if (!Number.isInteger(bedNumber) || bedNumber < 1) {
    throw new BadRequestError("A bed number must be a positive integer.");
  }
  return `${wardPrefix.toUpperCase()}-${String(bedNumber).padStart(2, "0")}`;
}

/* ----------------------------------------------------------- compound */

/**
 * The identifier pair returned by every create operation.
 * The frontend addresses patients by `emrId`; internal joins use `id`.
 */
export interface Identified<TKey extends string = string> {
  id: Uuid;
  businessId: BusinessId;
  /** The field name the frontend uses, e.g. `emrId` or `appointmentId`. */
  businessKey: TKey;
}

export function identify<TKey extends string>(id: Uuid, businessId: BusinessId, businessKey: TKey): Identified<TKey> {
  return { id, businessId, businessKey };
}

/* --------------------------------------------------------- test clock */

/** Current instant as an ISO string — what `now` means everywhere. */
export function nowIso(): string {
  return clock().toISOString();
}

export function nowDate(): Date {
  return clock();
}

/** Business "today" in UTC, the key the dashboard groups by. */
export function todayKey(): string {
  return toDateKey(clock());
}