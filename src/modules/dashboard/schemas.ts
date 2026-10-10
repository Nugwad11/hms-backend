/**
 * Dashboard + alerts — wire schemas.
 *
 * Three endpoints, mirrored verbatim from the frontend's own derivations:
 *
 *   GET /api/v1/dashboard/summary    `dashboardCounts()` (lib/mock-data.ts 2264)
 *   GET /api/v1/dashboard/nav-counts `getNavCounts()`     (lib/counts.ts 16)
 *   GET /api/v1/alerts               `getAlerts()`        (lib/alerts.ts 26)
 *
 * The summary and nav-counts payloads are **objects**, so they carry the same
 * plain `{ data }` envelope as `/meta/config` and `/meta/today` — not the
 * `Paginated` envelope a list would use. `/alerts` returns a **bare array**,
 * again as `{ data }` (the mock exports `getAlerts()` as an array).
 *
 * ## The 22-vs-23 KPI discrepancy
 *
 * `guide.md` §1.2 describes `/dashboard/summary` as "22 KPIs"; the frontend's
 * `dashboardCounts()` returns **23 keys**. The contract that ships is the code,
 * so 23 is what this module serves. `beds` is not a number — it is the
 * `bedOccupancy()` object (`lib/mock-data.ts` 776) — which is very likely why a
 * hand count landed on 22. Recorded in `BUILD_STATUS.md`.
 */
import { z } from "zod";

/* --------------------------------------------------------------- occupancy */

/**
 * `bedOccupancy()` — counts of the `beds.status` denormalised cache over the
 * facility's active beds. Identical shape to directory's `BedOccupancyWire`;
 * the two endpoints must not drift, but the dashboard cannot import the
 * directory repository (§4.3), so the type is restated here.
 */
export interface BedOccupancyWire {
  total: number;
  occupied: number;
  available: number;
  cleaning: number;
  reserved: number;
  percentOccupied: number;
}

/* ---------------------------------------------------------------- summary */

/**
 * `dashboardCounts()`, 23 keys. Every key except `beds` is a count or a money
 * total; `beds` is the occupancy object above.
 *
 * `unbilledTotal` and `claimsOutstanding` are major-unit display numbers —
 * money on this API is a JS number only where the frontend contract says so
 * (the billing and patients lists do the same); arithmetic is done in minor
 * units and converted once at the edge.
 */
export interface DashboardSummaryWire {
  appointmentsToday: number;
  checkedIn: number;
  awaitingConfirmation: number;
  walkIns: number;
  encountersInProgress: number;
  awaitingCharting: number;
  inbound: number;
  beds: BedOccupancyWire;
  labOpen: number;
  labAwaitingApproval: number;
  labRejected: number;
  imagingAwaiting: number;
  prescriptionsOpen: number;
  prescriptionsFilled: number;
  allergyAlerts: number;
  proceduresStarted: number;
  unbilledCount: number;
  unbilledTotal: number;
  claimsOpen: number;
  claimsDraft: number;
  claimsOutstanding: number;
  tasksDue: number;
  tasksOverdue: number;
}

/* ------------------------------------------------------------- nav counts */

/**
 * `getNavCounts()` — exactly eight route keys. The frontend types this as
 * `Record<string, number>`, so the wire keeps that shape rather than a closed
 * interface; the service is what guarantees the eight keys.
 */
export type NavCountsWire = Record<string, number>;

/* ----------------------------------------------------------------- alerts */

/** `Tone` as `lib/alerts.ts` uses it — only these three branches exist. */
export type AlertToneWire = "info" | "warn" | "danger";

/** The frontend's `AppAlert` (`lib/alerts.ts` 11). */
export interface AppAlertWire {
  id: string;
  tone: AlertToneWire;
  title: string;
  detail: string;
  href: string;
}

/* ---------------------------------------------------------------- queries */

/**
 * Neither `/dashboard/summary`, `/dashboard/nav-counts` nor `/alerts` takes a
 * parameter, so each route validates an **empty** query and strips anything a
 * caller appends. `.strip()` is what makes the empty-object schema tolerant of
 * an unknown query parameter instead of rejecting it (422), matching the other
 * no-parameter routes.
 */
export const emptyQuerySchema = z.object({}).strip();

export type EmptyQuery = z.infer<typeof emptyQuerySchema>;