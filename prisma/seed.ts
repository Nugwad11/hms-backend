/**
 * Meridian HMS — database seed (Task 9.3, guide.md Appendix B)
 */
import { createHash, randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import { ALL_PERMISSIONS, ID_SERIES, PERMISSIONS } from "../src/config/constants.js";
import { env, isProduction } from "../src/config/env.js";
import { dashboardSummary } from "../src/modules/dashboard/service.js";
import { hashPassword } from "../src/platform/auth/crypto.js";
import { rawPrisma } from "../src/platform/db/prisma.js";
import { runWithContext } from "../src/platform/db/request-context.js";
import { addDays, addMinutes, startOfDayInZone } from "../src/shared/datetime.js";
import { formatId, newId } from "../src/shared/ids.js";
import { ROLES } from "../src/shared/status-registry.js";

type Tx = Prisma.TransactionClient;

const FACILITY_SLUG = "meridian-general";
const ID_DATE = new Date(`${env.SEED_ID_DATE}T00:00:00.000Z`);

function periodKeyFor(period: string, at: Date): string {
  const iso = at.toISOString();
  if (period === "day") return iso.slice(0, 10);
  if (period === "month") return iso.slice(0, 7);
  if (period === "year") return iso.slice(0, 4);
  return "global";
}

const COUNTER_LAST: Array<{ key: keyof typeof ID_SERIES; lastSeq: number }> = [
  { key: "PATIENT", lastSeq: 12 },
  { key: "APPOINTMENT", lastSeq: 112 },
  { key: "ENCOUNTER", lastSeq: 46 },
  { key: "ADMISSION", lastSeq: 203 },
  { key: "LAB_REQUEST", lastSeq: 308 },
  { key: "PRESCRIPTION", lastSeq: 405 },
  { key: "CLAIM", lastSeq: 505 },
  { key: "MEDICAL_REPORT", lastSeq: 603 },
  { key: "CONSUMABLE", lastSeq: 703 },
  { key: "PHYSIOTHERAPY", lastSeq: 4 },
  { key: "PROCEDURE", lastSeq: 113 },
  { key: "IMAGING_REQUEST", lastSeq: 5 },
];

function tzTodayStart(): Date {
  return startOfDayInZone(new Date(), env.DEFAULT_TIMEZONE);
}

function tzTodayAt(time = "09:00"): Date {
  const start = tzTodayStart();
  const [hh = 9, mm = 0] = time.split(":").map((x) => parseInt(x, 10));
  return addMinutes(start, hh * 60 + mm);
}

function tzDaysAgo(days: number, time = "09:00"): Date {
  const start = tzTodayStart();
  const [hh = 9, mm = 0] = time.split(":").map((x) => parseInt(x, 10));
  const d = addDays(start, -days);
  return addMinutes(d, hh * 60 + mm);
}

async function hashDemo(): Promise<string> {
  return hashPassword(env.SEED_DEMO_PASSWORD ?? "password123!");
}

async function hashAdmin(): Promise<string> {
  return hashPassword(env.SEED_ADMIN_PASSWORD ?? "password123!");
}

const ROLE_PERMS: Record<string, string[]> = {
  admin: [...ALL_PERMISSIONS],
  doctor: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.PATIENTS_READ,
    PERMISSIONS.PATIENTS_READ_PHI,
    PERMISSIONS.PATIENTS_WRITE,
    PERMISSIONS.SCHEDULING_READ,
    PERMISSIONS.SCHEDULING_WRITE,
    PERMISSIONS.ENCOUNTERS_READ,
    PERMISSIONS.ENCOUNTERS_WRITE,
    PERMISSIONS.ENCOUNTERS_SIGN,
    PERMISSIONS.INPATIENT_READ,
    PERMISSIONS.INPATIENT_WRITE,
    PERMISSIONS.INPATIENT_ADMIT,
    PERMISSIONS.INPATIENT_DISCHARGE,
    PERMISSIONS.NURSING_READ,
    PERMISSIONS.LAB_READ,
    PERMISSIONS.IMAGING_READ,
    PERMISSIONS.PHARMACY_READ,
    PERMISSIONS.PHARMACY_WRITE,
    PERMISSIONS.PROCEDURES_READ,
    PERMISSIONS.PROCEDURES_WRITE,
    PERMISSIONS.CONSUMABLES_READ,
    PERMISSIONS.BILLING_READ,
    PERMISSIONS.ANTENATAL_READ,
    PERMISSIONS.ANTENATAL_WRITE,
    PERMISSIONS.PHYSIOTHERAPY_READ,
    PERMISSIONS.REPORTS_READ,
    PERMISSIONS.REPORTS_WRITE,
    PERMISSIONS.REFERRALS_READ,
    PERMISSIONS.REFERRALS_WRITE,
    PERMISSIONS.FETAL_MONITORING_READ,
    PERMISSIONS.FETAL_MONITORING_WRITE,
  ],
  nurse: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.PATIENTS_READ,
    PERMISSIONS.PATIENTS_READ_PHI,
    PERMISSIONS.NURSING_READ,
    PERMISSIONS.NURSING_WRITE,
    PERMISSIONS.NURSING_ADMINISTER,
    PERMISSIONS.INPATIENT_READ,
    PERMISSIONS.INPATIENT_WRITE,
    PERMISSIONS.SCHEDULING_READ,
    PERMISSIONS.ENCOUNTERS_READ,
    PERMISSIONS.LAB_READ,
    PERMISSIONS.IMAGING_READ,
    PERMISSIONS.PHARMACY_READ,
    PERMISSIONS.CONSUMABLES_READ,
    PERMISSIONS.BILLING_READ,
    PERMISSIONS.PROCEDURES_READ,
  ],
  pharmacist: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.PATIENTS_READ,
    PERMISSIONS.PHARMACY_READ,
    PERMISSIONS.PHARMACY_WRITE,
    PERMISSIONS.PHARMACY_DISPENSE,
    PERMISSIONS.PHARMACY_MANAGE_STOCK,
    PERMISSIONS.BILLING_READ,
    PERMISSIONS.ENCOUNTERS_READ,
    PERMISSIONS.LAB_READ,
  ],
  lab_technician: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.PATIENTS_READ,
    PERMISSIONS.LAB_READ,
    PERMISSIONS.LAB_WRITE,
    PERMISSIONS.LAB_APPROVE,
    PERMISSIONS.ENCOUNTERS_READ,
    PERMISSIONS.IMAGING_READ,
    PERMISSIONS.BILLING_READ,
  ],
  billing_officer: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.PATIENTS_READ,
    PERMISSIONS.BILLING_READ,
    PERMISSIONS.BILLING_WRITE,
    PERMISSIONS.BILLING_WRITE_OFF,
    PERMISSIONS.BILLING_APPROVE_CLAIM,
    PERMISSIONS.ENCOUNTERS_READ,
    PERMISSIONS.LAB_READ,
    PERMISSIONS.IMAGING_READ,
    PERMISSIONS.PHARMACY_READ,
    PERMISSIONS.PROCEDURES_READ,
    PERMISSIONS.CONSUMABLES_READ,
    PERMISSIONS.REPORTS_READ,
    PERMISSIONS.INPATIENT_READ,
    PERMISSIONS.SCHEDULING_READ,
  ],
  receptionist: [
    PERMISSIONS.DASHBOARD_READ,
    PERMISSIONS.PATIENTS_READ,
    PERMISSIONS.PATIENTS_WRITE,
    PERMISSIONS.SCHEDULING_READ,
    PERMISSIONS.SCHEDULING_WRITE,
    PERMISSIONS.ENCOUNTERS_READ,
    PERMISSIONS.BILLING_READ,
    PERMISSIONS.REFERRALS_READ,
  ],
};
