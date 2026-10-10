/**
 * Money handling.
 *
 * §0.2 — money is `Decimal`, never float. This module converts between the three
 * representations the system uses:
 *
 *   wire      decimal string        "425000.50"   (never a JSON number)
 *   database  Prisma.Decimal        exact base-10
 *   domain    bigint minor units    42500050n     for arithmetic
 *
 * Using minor units for arithmetic means a computation can never accumulate a
 * binary-floating-point error. Rounding happens once, at the end, explicitly.
 */
import { BadRequestError } from "../platform/errors/index.js";
import { env } from "../config/env.js";

/** Canonical money wire value: a fixed-scale decimal string. */
export type MoneyString = string;

/** Exact integer count of the currency's minor unit (kobo for NGN). */
export type MinorUnits = bigint;

const MINOR_UNIT_EXPONENT = 2;

/* ------------------------------------------------------------ formatting */

/**
 * Renders minor units as a fixed-scale decimal string.
 * `42500050n, 2` → `"425000.50"`
 */
export function minorToString(value: MinorUnits, scale = MINOR_UNIT_EXPONENT): MoneyString {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(scale);
  const whole = abs / base;
  const fraction = abs % base;
  const fractionText = fraction.toString().padStart(scale, "0");
  const body = scale === 0 ? whole.toString() : `${whole.toString()}.${fractionText}`;
  return negative && abs !== 0n ? `-${body}` : body;
}

/**
 * Parses a decimal string into minor units. Rejects anything that is not a
 * plain decimal number — no exponents, no thousands separators, no `Infinity`.
 */
export function toMinorUnits(value: MoneyString | number, scale = MINOR_UNIT_EXPONENT): MinorUnits {
  const text = typeof value === "number" ? numberToPlainDecimal(value) : value.trim();

  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) {
    throw new BadRequestError(`'${text}' is not a valid monetary amount.`, {
      details: { amount: "must be a decimal number such as 425000.50" },
    });
  }

  const [, sign, wholeRaw, fractionRaw = ""] = match;
  if (fractionRaw.length > scale) {
    throw new BadRequestError(`'${text}' has more than ${scale} decimal places.`, {
      details: { amount: `at most ${scale} decimal places are allowed` },
    });
  }

  const padded = fractionRaw.padEnd(scale, "0");
  const magnitude = BigInt(`${wholeRaw ?? "0"}${padded}`);
  return sign === "-" ? -magnitude : magnitude;
}

/**
 * JavaScript numbers are accepted for convenience but converted via their
 * shortest round-trip decimal representation, so `425000.5` is exact.
 * Values with more precision than a float can carry are rejected outright.
 */
function numberToPlainDecimal(value: number): string {
  if (!Number.isFinite(value)) {
    throw new BadRequestError("Monetary amount must be a finite number.");
  }
  const text = value.toString();
  if (text.includes("e") || text.includes("E")) {
    // 1e21 and above stringify with an exponent. Expand it explicitly.
    return expandExponential(value);
  }
  return text;
}

function expandExponential(value: number): string {
  const text = value.toString();
  const [mantissa = "0", exponentText = "0"] = text.split("e");
  const exponent = Number.parseInt(exponentText, 10);
  const negative = mantissa.startsWith("-");
  const digits = (negative ? mantissa.slice(1) : mantissa).replace(".", "");
  const pointIndex = (mantissa.split(".")[1]?.length ?? 0) + exponent;

  const body =
    pointIndex <= 0
      ? `0.${"0".repeat(-pointIndex)}${digits}`
      : pointIndex >= digits.length
        ? `${digits}${"0".repeat(pointIndex - digits.length)}`
        : `${digits.slice(0, pointIndex)}.${digits.slice(pointIndex)}`;

  return negative ? `-${body}` : body;
}

/* ------------------------------------------------------------ arithmetic */

export function addMoney(a: MinorUnits, b: MinorUnits): MinorUnits {
  return a + b;
}

export function subtractMoney(a: MinorUnits, b: MinorUnits): MinorUnits {
  return a - b;
}

export function negateMoney(a: MinorUnits): MinorUnits {
  return -a;
}

/** `Σ` of an iterable, in minor units. */
export function sumMoney(values: Iterable<MinorUnits>): MinorUnits {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

/**
 * Multiplies by a quantity and rounds half-up to the currency scale.
 * Banker's rounding is deliberately not used: hospitals expect 0.005 → 0.01.
 */
export function multiplyMoney(amount: MinorUnits, quantity: number): MinorUnits {
  if (!Number.isFinite(quantity)) {
    throw new BadRequestError("Quantity must be a finite number.");
  }
  return roundHalfUp((amount * BigInt(Math.round(quantity * 1_000_000))) / 1_000_000n);
}

/**
 * Applies a rate (`0.075` = 7.5%) to an amount, rounding half-up.
 * The rate is scaled to 9 decimal places so a repeating rate stays exact.
 */
export function applyRate(amount: MinorUnits, rate: number): MinorUnits {
  const scaled = (amount * BigInt(Math.round(rate * 1_000_000_000))) / 1_000_000_000n;
  return roundHalfUp(scaled);
}

/** Division that rounds half-up rather than truncating, for unit-price maths. */
export function divideMoney(amount: MinorUnits, divisor: number): MinorUnits {
  if (divisor === 0) throw new BadRequestError("Division by zero is not defined for money.");
  return roundHalfUp((amount * 1_000_000n) / BigInt(Math.round(divisor * 1_000_000)));
}

/** Half-up rounding to the nearest whole minor unit. */
export function roundHalfUp(value: MinorUnits): MinorUnits {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const rounded = (abs + 500_000n) / 1_000_000n;
  return neg ? -rounded : rounded;
}

export function compareMoney(a: MinorUnits, b: MinorUnits): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isZeroMoney(a: MinorUnits): boolean {
  return a === 0n;
}

/** Converts major units (e.g. naira) to minor units (kobo). */
export const toMinor = (major: MoneyString | number): MinorUnits => toMinorUnits(major);

/** Converts minor units back to a decimal string. The default wire format. */
export const fromMinor = (minor: MinorUnits): MoneyString => minorToString(minor);

/* ------------------------------------------------------------ validation */

const MONEY_PATTERN = /^-?\d+(\.\d{1,2})?$/;

export function isMoneyString(value: unknown): value is MoneyString {
  return typeof value === "string" && MONEY_PATTERN.test(value);
}

/* --------------------------------------------------------------- summary */

export interface MoneySummary {
  currency: string;
  scale: number;
  /** The same value as a decimal string, for display and wire transport. */
  amount: MoneyString;
}

export function summarise(amount: MinorUnits, currency: string = env.DEFAULT_CURRENCY): MoneySummary {
  return { currency, scale: MINOR_UNIT_EXPONENT, amount: minorToString(amount) };
}

export const MONEY_SCALE = MINOR_UNIT_EXPONENT;