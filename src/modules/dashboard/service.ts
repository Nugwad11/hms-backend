/**
 * Dashboard + alerts — service.
 *
 * Three endpoints, mirrored verbatim from the frontend's own derivations:
 *
 *   GET /api/v1/dashboard/summary    `dashboardCounts()` (lib/mock-data.ts 2264)
 *   GET /api/v1/dashboard/nav-counts `getNavCounts()`     (lib/counts.ts 16)
 *   GET /api/v1/alerts               `getAlerts()`        (lib/alerts.ts 26)
 *
 * ## One summary, two projections
 *
 * The nav counts are a projection of the same KPI object the summary serves, so
 * the sidebar depth and the dashboard tile for a queue can never disagree. Each
 * endpoint opens its own read transaction and calls `computeSummary`; the only
 * difference is which keys leave on the wire.
 *
 * ## "Today" is the facility's calendar day
 *
 * The mock hardcodes `"2016-05-04"`; here "today" is
 * `startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE)` through `addDays(…, 1)`,
 * the same boundary `/meta/today` defines. A midnight job and this dashboard
 * must agree at 00:00 in the facility's timezone, not in UTC.
 *
 * ## The 22-vs-23 KPI discrepancy
 *
 * `guide.md` §1.2 calls this "22 KPIs"; `dashboardCounts()` returns **23** keys.
 * The shipped code is the contract, so 23 is served. `beds` is the
 * `bedOccupancy()` **object**, not a count, which is the likely origin of the
 * off-by-one. Recorded in `BUILD_STATUS.md`.
 *
 * ## Money
 *
 * `unbilledTotal` / `claimsOutstanding` are summed in minor units
 * (`shared/money.ts`) and converted once at the edge, so no float error can
 * accumulate. They leave as JS numbers because that is what the frontend
 * contract computes.
 */
import { env } from "../../config/env.js";
import type { Tx } from "../../platform/db/prisma.js";
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import { addDays, startOfDayInZone } from "../../shared/datetime.js";
import { minorToString, toMinorUnits } from "../../shared/money.js";
import type { Avpu } from "../../shared/status-registry.js";
import { alertDetail, ewsFrom, isAlerting, toneFor, type EwsVitals } from "../nursing/domain/ews.js";
import {
  countClaims,
  countClinicalTasks,
  countImagingRequests,
  countInboundAdmissions,
  countLabRequests,
  countPrescriptions,
  countProcedures,
  findAppointmentsToday,
  findBedStatuses,
  findEncountersByState,
  findInboundAdmissions,
  findLatestVitals,
  findOutstandingClaims,
  findOverdueTasks,
  findRejectedLabRequests,
  findUnbilledLines,
  type MoneyValue,
} from "./repository.js";
import type {
  AppAlertWire,
  BedOccupancyWire,
  DashboardSummaryWire,
  NavCountsWire,
} from "./schemas.js";

/** The facility's business "today" as UTC instants, `[start, start + 1d)`. */
function todayBounds(): { from: Date; to: Date } {
  const from = startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE);
  return { from, to: addDays(from, 1) };
}

/** A `Decimal(18,2)` arrives as a `Prisma.Decimal`; the fake stores a number. */
function toMajorUnits(value: MoneyValue): number {
  return typeof value === "number" ? value : value.toNumber();
}

/**
 * `Σ amount` in minor units, converted to a display number once. Money is never
 * accumulated as a float; the conversion to a JS number happens only here, at
 * the edge, exactly as the billing list's `toMoney` does.
 */
function sumAmounts(rows: Array<{ amount: MoneyValue }>): number {
  let total = 0n;
  for (const row of rows) total += toMinorUnits(toMajorUnits(row.amount));
  return Number(minorToString(total));
}

/**
 * `bedOccupancy()` over the `beds.status` denormalised cache: active beds only,
 * an unrecognised status counted as `reserved` rather than dropped, and an empty
 * facility reading 0. Mirrors directory's `/beds/occupancy` exactly.
 */
function occupancy(statuses: Array<{ status: string }>): BedOccupancyWire {
  const counts = { occupied: 0, available: 0, cleaning: 0, reserved: 0 };
  for (const bed of statuses) {
    if (bed.status === "Occupied") counts.occupied += 1;
    else if (bed.status === "Available") counts.available += 1;
    else if (bed.status === "Cleaning") counts.cleaning += 1;
    else counts.reserved += 1;
  }
  const total = statuses.length;
  return {
    total,
    occupied: counts.occupied,
    available: counts.available,
    cleaning: counts.cleaning,
    reserved: counts.reserved,
    percentOccupied: total === 0 ? 0 : Math.round((counts.occupied / total) * 100),
  };
}

/**
 * The summary wire plus the one internal count nav-counts needs but the summary
 * does not expose: lab requests still in `"Open request"` (nav imaging sums it
 * with `imagingAwaiting`, mirroring `getNavCounts()`).
 */
interface SummaryCounts extends DashboardSummaryWire {
  imagingOpen: number;
}

/** 10-second micro-cache for facility dashboard summary & alerts to avoid repetitive 28-query DB scans */
const summaryCache = new Map<string, { data: SummaryCounts; timestamp: number }>();
const alertsCache = new Map<string, { data: AppAlertWire[]; timestamp: number }>();

export function clearDashboardCache(): void {
  summaryCache.clear();
  alertsCache.clear();
}

/**
 * Fast path: computes all 23 summary counts in a single round-trip raw SQL query.
 * Falls back to model queries if $queryRaw is unsupported (e.g. in unit tests with fake-db).
 */
async function computeSummaryFast(tx: Tx, facilityId: string): Promise<SummaryCounts | null> {
  try {
    const { from, to } = todayBounds();
    const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
      SELECT
        (SELECT count(*) FROM appointments WHERE "facilityId" = ${facilityId}::uuid AND "cancelledAt" IS NULL AND "startsAt" >= ${from} AND "startsAt" < ${to}) as "appointmentsToday",
        (SELECT count(*) FROM appointments WHERE "facilityId" = ${facilityId}::uuid AND "cancelledAt" IS NULL AND "startsAt" >= ${from} AND "startsAt" < ${to} AND "checkedIn" = true) as "checkedIn",
        (SELECT count(*) FROM appointments WHERE "facilityId" = ${facilityId}::uuid AND "cancelledAt" IS NULL AND "startsAt" >= ${from} AND "startsAt" < ${to} AND state = 'Unconfirmed') as "awaitingConfirmation",
        (SELECT count(*) FROM appointments WHERE "facilityId" = ${facilityId}::uuid AND "cancelledAt" IS NULL AND "startsAt" >= ${from} AND "startsAt" < ${to} AND "walkIn" = true) as "walkIns",
        (SELECT count(*) FROM encounters WHERE "facilityId" = ${facilityId}::uuid AND state = 'In progress') as "encountersInProgress",
        (SELECT count(*) FROM encounters WHERE "facilityId" = ${facilityId}::uuid AND state = 'Checked in' AND "signedOff" = false) as "awaitingCharting",
        (SELECT count(*) FROM admissions WHERE "facilityId" = ${facilityId}::uuid AND "admittedAt" IS NOT NULL AND "bedId" IS NULL) as "inbound",
        (SELECT count(*) FROM beds WHERE "facilityId" = ${facilityId}::uuid AND active = true) as "bedsTotal",
        (SELECT count(*) FROM beds WHERE "facilityId" = ${facilityId}::uuid AND active = true AND status = 'Occupied') as "bedsOccupied",
        (SELECT count(*) FROM beds WHERE "facilityId" = ${facilityId}::uuid AND active = true AND status = 'Available') as "bedsAvailable",
        (SELECT count(*) FROM beds WHERE "facilityId" = ${facilityId}::uuid AND active = true AND status = 'Cleaning') as "bedsCleaning",
        (SELECT count(*) FROM beds WHERE "facilityId" = ${facilityId}::uuid AND active = true AND status NOT IN ('Occupied', 'Available', 'Cleaning')) as "bedsReserved",
        (SELECT count(*) FROM lab_requests WHERE "facilityId" = ${facilityId}::uuid AND state = 'Open Request') as "labOpen",
        (SELECT count(*) FROM lab_requests WHERE "facilityId" = ${facilityId}::uuid AND state = 'Awaiting approval') as "labAwaitingApproval",
        (SELECT count(*) FROM lab_requests WHERE "facilityId" = ${facilityId}::uuid AND state = 'Rejected') as "labRejected",
        (SELECT count(*) FROM imaging_requests WHERE "facilityId" = ${facilityId}::uuid AND state = 'Open request') as "imagingOpen",
        (SELECT count(*) FROM imaging_requests WHERE "facilityId" = ${facilityId}::uuid AND state = 'Awaiting') as "imagingAwaiting",
        (SELECT count(*) FROM prescriptions WHERE "facilityId" = ${facilityId}::uuid AND state = 'Open') as "prescriptionsOpen",
        (SELECT count(*) FROM prescriptions WHERE "facilityId" = ${facilityId}::uuid AND state = 'Filled') as "prescriptionsFilled",
        (SELECT count(*) FROM prescriptions WHERE "facilityId" = ${facilityId}::uuid AND "allergyAlert" IS NOT NULL) as "allergyAlerts",
        (SELECT count(*) FROM procedure_requests WHERE "facilityId" = ${facilityId}::uuid AND status = 'Started') as "proceduresStarted",
        (SELECT count(*) FROM bill_lines WHERE "facilityId" = ${facilityId}::uuid AND billed = false AND "voidedAt" IS NULL) as "unbilledCount",
        (SELECT COALESCE(sum(amount), 0) FROM bill_lines WHERE "facilityId" = ${facilityId}::uuid AND billed = false AND "voidedAt" IS NULL) as "unbilledTotal",
        (SELECT count(*) FROM claims WHERE "facilityId" = ${facilityId}::uuid AND state = 'Open') as "claimsOpen",
        (SELECT count(*) FROM claims WHERE "facilityId" = ${facilityId}::uuid AND state = 'Draft') as "claimsDraft",
        (SELECT COALESCE(sum(amount), 0) FROM claims WHERE "facilityId" = ${facilityId}::uuid AND state != 'Paid') as "claimsOutstanding",
        (SELECT count(*) FROM clinical_tasks WHERE "facilityId" = ${facilityId}::uuid AND status = 'Due') as "tasksDue",
        (SELECT count(*) FROM clinical_tasks WHERE "facilityId" = ${facilityId}::uuid AND status = 'Overdue') as "tasksOverdue"
    `;

    const row = rows[0];
    if (!row || row["appointmentsToday"] === undefined) return null;

    const totalBeds = Number(row["bedsTotal"] ?? 0);
    const occupiedBeds = Number(row["bedsOccupied"] ?? 0);

    return {
      appointmentsToday: Number(row["appointmentsToday"] ?? 0),
      checkedIn: Number(row["checkedIn"] ?? 0),
      awaitingConfirmation: Number(row["awaitingConfirmation"] ?? 0),
      walkIns: Number(row["walkIns"] ?? 0),
      encountersInProgress: Number(row["encountersInProgress"] ?? 0),
      awaitingCharting: Number(row["awaitingCharting"] ?? 0),
      inbound: Number(row["inbound"] ?? 0),
      beds: {
        total: totalBeds,
        occupied: occupiedBeds,
        available: Number(row["bedsAvailable"] ?? 0),
        cleaning: Number(row["bedsCleaning"] ?? 0),
        reserved: Number(row["bedsReserved"] ?? 0),
        percentOccupied: totalBeds === 0 ? 0 : Math.round((occupiedBeds / totalBeds) * 100),
      },
      labOpen: Number(row["labOpen"] ?? 0),
      labAwaitingApproval: Number(row["labAwaitingApproval"] ?? 0),
      labRejected: Number(row["labRejected"] ?? 0),
      imagingOpen: Number(row["imagingOpen"] ?? 0),
      imagingAwaiting: Number(row["imagingAwaiting"] ?? 0),
      prescriptionsOpen: Number(row["prescriptionsOpen"] ?? 0),
      prescriptionsFilled: Number(row["prescriptionsFilled"] ?? 0),
      allergyAlerts: Number(row["allergyAlerts"] ?? 0),
      proceduresStarted: Number(row["proceduresStarted"] ?? 0),
      unbilledCount: Number(row["unbilledCount"] ?? 0),
      unbilledTotal: Number(row["unbilledTotal"] ?? 0),
      claimsOpen: Number(row["claimsOpen"] ?? 0),
      claimsDraft: Number(row["claimsDraft"] ?? 0),
      claimsOutstanding: Number(row["claimsOutstanding"] ?? 0),
      tasksDue: Number(row["tasksDue"] ?? 0),
      tasksOverdue: Number(row["tasksOverdue"] ?? 0),
    };
  } catch {
    return null;
  }
}

/**
 * Every KPI, computed once per request.
 * Tries the single-statement aggregate query first for speed, falling back to
 * concurrent model queries.
 */
async function computeSummary(tx: Tx, facilityId: string): Promise<SummaryCounts> {
  const isTest = process.env.NODE_ENV === "test";
  if (!isTest) {
    const cached = summaryCache.get(facilityId);
    if (cached && Date.now() - cached.timestamp < 10000) {
      return cached.data;
    }
  }

  const fast = await computeSummaryFast(tx, facilityId);
  if (fast) {
    if (!isTest) summaryCache.set(facilityId, { data: fast, timestamp: Date.now() });
    return fast;
  }

  const { from, to } = todayBounds();
  const [
    appointments,
    encounters,
    inbound,
    beds,
    labOpen,
    labAwaitingApproval,
    labRejected,
    imagingOpen,
    imagingAwaiting,
    prescriptionsOpen,
    prescriptionsFilled,
    allergyAlerts,
    proceduresStarted,
    unbilledLines,
    claimsOpen,
    claimsDraft,
    outstandingClaims,
    tasksDue,
    tasksOverdue,
  ] = await Promise.all([
    findAppointmentsToday(tx, { facilityId, startsAt: { gte: from, lt: to }, cancelledAt: null }),
    findEncountersByState(tx, { facilityId, state: { in: ["In progress", "Checked in"] } }),
    countInboundAdmissions(tx, { facilityId, admittedAt: { not: null }, bedId: null }),
    findBedStatuses(tx, { facilityId, active: true }),
    countLabRequests(tx, { facilityId, state: "Open Request" }),
    countLabRequests(tx, { facilityId, state: "Awaiting approval" }),
    countLabRequests(tx, { facilityId, state: "Rejected" }),
    countImagingRequests(tx, { facilityId, state: "Open request" }),
    countImagingRequests(tx, { facilityId, state: "Awaiting" }),
    countPrescriptions(tx, { facilityId, state: "Open" }),
    countPrescriptions(tx, { facilityId, state: "Filled" }),
    countPrescriptions(tx, { facilityId, allergyAlert: { not: null } }),
    countProcedures(tx, { facilityId, status: "Started" }),
    findUnbilledLines(tx, { facilityId, billed: false, voidedAt: null }),
    countClaims(tx, { facilityId, state: "Open" }),
    countClaims(tx, { facilityId, state: "Draft" }),
    findOutstandingClaims(tx, { facilityId, state: { not: "Paid" } }),
    countClinicalTasks(tx, { facilityId, status: "Due" }),
    countClinicalTasks(tx, { facilityId, status: "Overdue" }),
  ]);

  const result = {
    appointmentsToday: appointments.length,
    checkedIn: appointments.filter((a) => a.checkedIn).length,
    awaitingConfirmation: appointments.filter((a) => a.state === "Unconfirmed").length,
    walkIns: appointments.filter((a) => a.walkIn).length,
    encountersInProgress: encounters.filter((e) => e.state === "In progress").length,
    awaitingCharting: encounters.filter((e) => e.state === "Checked in" && !e.signedOff).length,
    inbound,
    beds: occupancy(beds),
    labOpen,
    labAwaitingApproval,
    labRejected,
    imagingAwaiting,
    imagingOpen,
    prescriptionsOpen,
    prescriptionsFilled,
    allergyAlerts,
    proceduresStarted,
    unbilledCount: unbilledLines.length,
    unbilledTotal: sumAmounts(unbilledLines),
    claimsOpen,
    claimsDraft,
    claimsOutstanding: sumAmounts(outstandingClaims),
    tasksDue,
    tasksOverdue,
  };

  if (!isTest) {
    summaryCache.set(facilityId, { data: result, timestamp: Date.now() });
  }

  return result;
}

/** `GET /api/v1/dashboard/summary` — the 23-key KPI object (a plain `{ data }`). */
export function dashboardSummary(): Promise<DashboardSummaryWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const { imagingOpen, ...wire } = await computeSummary(tx, facilityId);
      return wire;
    },
    { facilityId },
  );
}

/** `GET /api/v1/dashboard/nav-counts` — the sidebar depths, keyed by route. */
export function navCounts(): Promise<NavCountsWire> {
  const facilityId = requireFacilityId();
  return withReadTransaction(
    async (tx) => {
      const counts = await computeSummary(tx, facilityId);
      return {
        "/dashboard/appointments": counts.appointmentsToday,
        "/dashboard/encounters": counts.awaitingCharting,
        "/dashboard/inpatients": counts.inbound,
        "/dashboard/clinical-tasks": counts.tasksOverdue,
        "/dashboard/lab": counts.labOpen + counts.labAwaitingApproval + counts.labRejected,
        // Mock: imaging where state is "Open request" OR "Awaiting".
        "/dashboard/imaging": counts.imagingOpen + counts.imagingAwaiting,
        "/dashboard/pharmacy": counts.prescriptionsOpen,
        "/dashboard/billing": counts.unbilledCount + counts.claimsDraft,
      };
    },
    { facilityId },
  );
}

/** The score inputs, plus the observation instant `alertDetail` needs. */
type AlertVitals = EwsVitals & { recordedAt: Date };

function toAlertVitals(reading: {
  recordedAt: Date;
  respiratoryRate: number;
  oxygenSaturation: number;
  temperature: number;
  systolic: number;
  diastolic: number;
  pulse: number;
  avpu: string;
}): AlertVitals {
  return {
    respiratoryRate: reading.respiratoryRate,
    oxygenSaturation: reading.oxygenSaturation,
    temperature: reading.temperature,
    systolic: reading.systolic,
    pulse: reading.pulse,
    // The column is a plain string at the DB boundary; the registry's `Avpu`
    // union is what `ews.ts` scores, so the cast happens once, here.
    avpu: reading.avpu as Avpu,
    diastolic: reading.diastolic,
    recordedAt: reading.recordedAt,
  };
}

/** `"first last"` — the display name every alert branch prints. */
function displayName(patient: { firstName: string; lastName: string }): string {
  return `${patient.firstName} ${patient.lastName}`;
}

/**
 * `GET /api/v1/alerts` — the topbar feed, a bare array.
 *
 * Four branches in the order `lib/alerts.ts` builds them: EWS (one per patient,
 * from the latest non-voided reading), overdue clinical tasks, rejected lab
 * requests, and — only when there is at least one — the inbound-without-a-bed
 * info alert. EWS alerts are sorted by EMR id so the output is deterministic;
 * the mock relied on a JavaScript object's insertion order.
 */
export function alerts(): Promise<AppAlertWire[]> {
  const facilityId = requireFacilityId();
  const isTest = process.env.NODE_ENV === "test";
  if (!isTest) {
    const cached = alertsCache.get(facilityId);
    if (cached && Date.now() - cached.timestamp < 10000) {
      return Promise.resolve(cached.data);
    }
  }

  return withReadTransaction(
    async (tx) => {
      const [vitals, overdueTasks, rejectedLabs, inbound] = await Promise.all([
        findLatestVitals(tx, { facilityId, voidedAt: null }),
        findOverdueTasks(tx, { facilityId, status: "Overdue" }),
        findRejectedLabRequests(tx, { facilityId, state: "Rejected" }),
        findInboundAdmissions(tx, { facilityId, admittedAt: { not: null }, bedId: null }),
      ]);

      const feed: AppAlertWire[] = [];

      // The read is ordered patientId ASC, recordedAt DESC, id DESC, so the
      // first row for a patient is the newest; later rows for that patient are
      // skipped.
      const seen = new Set<string>();
      const ewsAlerts: AppAlertWire[] = [];
      for (const row of vitals) {
        const emrId = row.patient.emrId;
        if (seen.has(emrId)) continue;
        seen.add(emrId);
        const reading = toAlertVitals(row);
        const band = ewsFrom(reading);
        if (!isAlerting(band, env.EWS_ALERT_WARN_THRESHOLD)) continue;
        ewsAlerts.push({
          id: `ews-${emrId}`,
          tone: toneFor(band, env.EWS_ALERT_DANGER_THRESHOLD),
          title: `${displayName(row.patient)} — EWS ${band.score}`,
          detail: alertDetail(band, reading),
          href: `/dashboard/patients/${encodeURIComponent(emrId)}?tab=vitals`,
        });
      }
      ewsAlerts.sort((a, b) => a.id.localeCompare(b.id));
      feed.push(...ewsAlerts);

      for (const task of overdueTasks) {
        feed.push({
          id: task.id,
          tone: "warn",
          title: `${task.category} overdue — ${displayName(task.patient)}`,
          detail: `${task.interval}, ${task.completedCount} of ${task.taskCount} recorded.`,
          href: "/dashboard/clinical-tasks",
        });
      }

      for (const request of rejectedLabs) {
        feed.push({
          id: request.labRequestId,
          tone: "danger",
          title: `${request.labRequestId} rejected — ${displayName(request.patient)}`,
          detail: request.rejectedReason ?? "Specimen rejected by the laboratory.",
          href: "/dashboard/lab",
        });
      }

      if (inbound.length > 0) {
        feed.push({
          id: "inbound-beds",
          tone: "info",
          title: `${inbound.length} patient${inbound.length === 1 ? "" : "s"} awaiting a bed`,
          detail: inbound.map((admission) => displayName(admission.patient)).join(", "),
          href: "/dashboard/inpatients",
        });
      }

      if (!isTest) {
        alertsCache.set(facilityId, { data: feed, timestamp: Date.now() });
      }

      return feed;
    },
    { facilityId },
  );
}