/**
 * Early Warning Score.
 *
 * ADR-013 / §1.5 gap 5: the score is computed HERE on read and is never
 * persisted. `Bed.ewsScore` was both stored in seed data and recomputed in the
 * frontend's bed-board, which is two sources of truth that already disagree.
 * This port of `hms-frontend/lib/ews.ts` is now the only one.
 *
 * The banding thresholds and the label strings are wire format — the frontend
 * renders them verbatim, and `badge.tsx` has a tone entry per label.
 *
 * Zero imports outside `shared/datetime` (ADR-011): no Express, no Prisma.
 */
import type { Avpu, EwsLabel } from "../../../shared/status-registry.js";

export interface EwsVitals {
  respiratoryRate: number;
  oxygenSaturation: number;
  temperature: number;
  systolic: number;
  pulse: number;
  avpu: Avpu;
  /**
   * Not part of the score — NEWS bands on the systolic value alone — but carried
   * here so the alert detail line can print the full `120/80` reading.
   */
  diastolic?: number;
}

export interface EwsBand {
  score: number;
  /** 0 = low, 1 = medium, 2 = high, 3 = clinical emergency */
  level: 0 | 1 | 2 | 3;
  label: EwsLabel;
}

/* ------------------------------------------------------- component scores */

/** Respiratory rate, breaths per minute. */
const scoreRespiratoryRate = (rr: number): number =>
  rr <= 8 ? 3 : rr <= 11 ? 1 : rr <= 20 ? 0 : rr <= 24 ? 2 : 3;

/** Oxygen saturation, percent. */
const scoreOxygenSaturation = (spo2: number): number =>
  spo2 <= 91 ? 3 : spo2 <= 93 ? 2 : spo2 <= 95 ? 1 : 0;

/**
 * Systolic blood pressure. NEWS uses the systolic value alone; the frontend's
 * `Bed` only carried the systolic half, so the score is not redefined here.
 */
const scoreSystolic = (sys: number): number =>
  sys <= 90 ? 3 : sys <= 100 ? 2 : sys <= 110 ? 1 : sys <= 219 ? 0 : 3;

const scorePulse = (pulse: number): number =>
  pulse <= 40 ? 3 : pulse <= 50 ? 1 : pulse <= 90 ? 0 : pulse <= 110 ? 1 : pulse <= 130 ? 2 : 3;

/** Temperature, Celsius. */
const scoreTemperature = (t: number): number =>
  t <= 35 ? 3 : t <= 36 ? 1 : t <= 38 ? 0 : t <= 39 ? 1 : 2;

/** AVPU: Alert scores 0, anything less responsive scores 3. */
const scoreAvpu = (avpu: Avpu): number => (avpu === "A" ? 0 : 3);

/* ---------------------------------------------------------------- totals */

export function calculateEws(reading: EwsVitals): number {
  return (
    scoreRespiratoryRate(reading.respiratoryRate) +
    scoreOxygenSaturation(reading.oxygenSaturation) +
    scoreSystolic(reading.systolic) +
    scorePulse(reading.pulse) +
    scoreTemperature(reading.temperature) +
    scoreAvpu(reading.avpu)
  );
}

export function ewsBand(score: number): EwsBand {
  if (score >= 7) return { score, level: 3, label: "Clinical emergency" };
  if (score >= 5) return { score, level: 2, label: "High risk" };
  if (score >= 1) return { score, level: 1, label: "Medium risk" };
  return { score, level: 0, label: "Low risk" };
}

export function ewsFrom(reading: EwsVitals): EwsBand {
  return ewsBand(calculateEws(reading));
}

/** The wire shape the frontend bed board and alerts both consume. */
export interface EwsSummary extends EwsBand {
  /** True when the newest reading is older than EWS_VITALS_STALE_MINUTES. */
  stale: boolean;
  /** The reading the score was derived from. */
  observedAt: string | null;
}

export interface EwsSummaryOptions {
  thresholds: { warn: number; danger: number };
  staleAfterMinutes: number;
  now?: Date;
}

export function summariseEws(
  reading: (EwsVitals & { recordedAt: Date }) | null | undefined,
  options: EwsSummaryOptions,
): EwsSummary | null {
  if (!reading) return null;
  const band = ewsFrom(reading);
  const now = options.now ?? new Date();
  const ageMinutes = (now.getTime() - reading.recordedAt.getTime()) / 60_000;
  return {
    ...band,
    stale: ageMinutes > options.staleAfterMinutes,
    observedAt: reading.recordedAt.toISOString(),
  };
}

/** Does this band warrant an alert in the topbar? Mirrors `lib/alerts.ts`. */
export function isAlerting(band: EwsBand, warnThreshold: number): boolean {
  return band.score >= warnThreshold;
}

/** `"danger"` when at or above the danger threshold, else `"warn"`. */
export function toneFor(band: EwsBand, dangerThreshold: number): "danger" | "warn" {
  return band.score >= dangerThreshold ? "danger" : "warn";
}

/**
 * The detail line the alert carries. Formatted identically to the frontend so a
 * client rendering either path produces the same string.
 */
export function alertDetail(band: EwsBand, reading: EwsVitals & { recordedAt: Date }): string {
  return (
    `${band.label}. RR ${reading.respiratoryRate}, ` +
    `SpO₂ ${reading.oxygenSaturation}%, T ${reading.temperature} °C, ` +
    `BP ${reading.systolic}/${reading.diastolic ?? 0}, pulse ${reading.pulse}.`
  );
}