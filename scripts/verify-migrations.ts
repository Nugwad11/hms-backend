/**
 * Post-apply verification of the migrations — the §6.10 checklist, executable.
 *
 *   npm run db:deploy
 *   npm run db:verify
 *
 * Why this exists as a script rather than as SQL someone runs by hand:
 *
 * `prisma migrate deploy` reports *success* on SQL PostgreSQL accepted, and
 * `status-constraints.test.ts` proves the checked-in `0002` matches the
 * registry. Neither tells you that the database actually enforces what the
 * schema claims. The dangerous outcomes here are all SILENT:
 *
 *   • the role connected as can have `BYPASSRLS`, which outranks even `FORCE
 *     ROW LEVEL SECURITY` — policies then exist, list correctly in `pg_policies`,
 *     and protect nothing. Neon grants that attribute to roles made through its
 *     own console, and this is the failure that was actually found: every other
 *     line passed while both RLS checks failed (neondatabase/neon#12926);
 *   • the tenant resolver returns `0` instead of raising when the GUC is
 *     unset, so a missing tenant context reads as empty clinical data;
 *   • an unquoted `facilityId` inside `format()` is folded to `facilityid` and
 *     the policy loop matches zero tables — which is exactly what happened on
 *     the first attempt;
 *   • the exclusion constraint exists but a range shape lets a booking through.
 *
 * Every data-changing check runs in a transaction that is ALWAYS rolled back,
 * so this is safe to run against any environment, including production.
 *
 * Exit code 0 only if every check passes.
 */
import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { logger } from "../src/config/logger.js";
import { rawPrisma } from "../src/platform/db/prisma.js";
import { APP_DB_ROLE } from "../src/platform/db/transaction.js";
import { constraintName, constraintTargets } from "../src/shared/status-constraints.js";

// Half of this script's work is provoking errors on purpose: a refused UPDATE,
// a resolver that raises, an exclusion constraint that fires. Prisma's handler
// logs every one at error level, which would interleave a clean report with
// lines that look like a database on fire. The report is the verdict here; the
// log is noise. Restore with `logger.level = "info"` when debugging a failure.
logger.level = "silent";

type Tx = Prisma.TransactionClient;

/* ── harness ───────────────────────────────────────────────────────────────── */

type Status = "PASS" | "FAIL" | "INFO";
const results: { status: Status; name: string; detail: string }[] = [];

function report(status: Status, name: string, detail: string): void {
  results.push({ status, name, detail });
  const tag = status === "PASS" ? "[PASS]" : status === "FAIL" ? "[FAIL]" : "[info]";
  console.log(`  ${tag} ${name}${detail ? ` — ${detail}` : ""}`);
}

/** Sentinel thrown to force a rollback after a check's assertions have run. */
const ROLLBACK = "__verify_migrations_rollback__";

/**
 * Runs `fn` in a transaction that never commits.
 *
 * `fn` must catch any error it *expects* and return a verdict; an unexpected
 * error propagates here and fails the run. The marker error is rethrown by
 * Prisma's transaction wrapper, so it is unwound rather than reported.
 */
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const box: { value?: T } = {};
  try {
    await rawPrisma.$transaction(async (tx) => {
      box.value = await fn(tx);
      throw new Error(ROLLBACK);
    });
  } catch (err) {
    if (err instanceof Error && err.message === ROLLBACK) return box.value as T;
    throw err;
  }
  throw new Error("unreachable: the rollback marker was not raised");
}

/**
 * One line of an error, safe to print — no stack, no connection string.
 *
 * Prisma's message leads with `Invalid \`prisma.$queryRaw()\` invocation:` and
 * buries the SQLSTATE text after `Message: \``, so the header is stripped when
 * present. Otherwise the useful half of every error is the line nobody reads.
 */
function reason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const embedded = /Message: `([^`]+)`/s.exec(message);
  const text = embedded?.[1] ?? message;
  return (
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)[0]?.slice(0, 160) ?? ""
  );
}

/** True when the tenant resolver refused to answer. */
function isTenantResolverError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("app.current_facility is not set");
}

type Row = Record<string, unknown>;

async function select(tx: Tx, sql: string): Promise<Row[]> {
  return tx.$queryRawUnsafe<Row[]>(sql);
}

/* ── 1. catalog checks ─────────────────────────────────────────────────────── */

async function checkCatalog(): Promise<void> {
  // Tables carrying a tenant column, less the four read before a tenant exists.
  // This is computed rather than hard-coded so a new tenant table that is
  // silently left unscoped fails the run instead of lowering a magic number.
  const [expected] = await select(
    rawPrisma,
    `SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'facilityId'
        AND table_name NOT IN ('user_facilities','sessions','roles','outbox_events')`,
  );
  const expectedPolicies = Number(expected?.["n"] ?? 0);

  const [policies] = await select(
    rawPrisma,
    `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public'`,
  );
  const policyCount = Number(policies?.["n"] ?? 0);

  if (policyCount > 0 && policyCount === expectedPolicies) {
    report("PASS", "every tenant table has a policy", `${policyCount} policies`);
  } else if (policyCount === 0) {
    report(
      "FAIL",
      "every tenant table has a policy",
      "0 policies — the 0003 policy loop matched no table",
    );
  } else {
    report(
      "FAIL",
      "every tenant table has a policy",
      `${policyCount} policies, expected ${expectedPolicies}`,
    );
  }

  // FORCE is the whole ballgame: without it the owner (Prisma) bypasses RLS
  // and the policies are decorative.
  const notForced = await select(
    rawPrisma,
    `SELECT c.relname FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relrowsecurity AND NOT c.relforcerowsecurity
        AND n.nspname = 'public'`,
  );
  if (notForced.length === 0) {
    report("PASS", "every policy-enabled table is FORCEd", "");
  } else {
    report(
      "FAIL",
      "every policy-enabled table is FORCEd",
      notForced.map((r) => String(r["relname"])).join(", "),
    );
  }

  // The four bootstrap tables must stay open, or nobody can sign in: token
  // validation and facility choice both happen before a tenant is chosen.
  const exemptEnabled = await select(
    rawPrisma,
    `SELECT relname FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relrowsecurity AND n.nspname = 'public'
        AND relname IN ('user_facilities','sessions','roles','outbox_events')`,
  );
  if (exemptEnabled.length === 0) {
    report("PASS", "bootstrap tables remain unscoped", "user_facilities, sessions, roles, outbox_events");
  } else {
    report("FAIL", "bootstrap tables remain unscoped", exemptEnabled.map((r) => String(r["relname"])).join(", "));
  }

  /* ---- the one thing that makes any of the above real ---- */

  // Everything above describes a policy. None of it matters unless the role
  // running the query is subject to it: BYPASSRLS outranks FORCE ROW LEVEL
  // SECURITY, and Neon grants BYPASSRLS to roles created through its own
  // console (neondatabase/neon#12926). This was the one check that was failing
  // before 0004 existed, while every other line passed.
  const [appRole] = await select(
    rawPrisma,
    `SELECT rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = '${APP_DB_ROLE}'`,
  );
  if (!appRole) {
    report("FAIL", "application role exists", `${APP_DB_ROLE} is missing — migration 0004 not applied`);
  } else if (appRole["rolbypassrls"] !== false) {
    report(
      "FAIL",
      "application role exists",
      `${APP_DB_ROLE} has BYPASSRLS — PostgreSQL would ignore every policy`,
    );
  } else {
    report(
      "PASS",
      "application role exists",
      `${APP_DB_ROLE}, NOBYPASSRLS, login=${String(appRole["rolcanlogin"])}`,
    );
  }

  const [membership] = await select(
    rawPrisma,
    `SELECT pg_has_role(current_user, '${APP_DB_ROLE}', 'MEMBER') AS ok`,
  );
  if (membership?.["ok"] === true) {
    report("PASS", "connecting role may assume it", `SET LOCAL ROLE ${APP_DB_ROLE} will succeed`);
  } else {
    report("FAIL", "connecting role may assume it", `no membership in ${APP_DB_ROLE}`);
  }

  /* ---- every CHECK constraint the registry declares ---- */

  const existing = await select(
    rawPrisma,
    `SELECT c.conname, t.relname FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE c.contype = 'c' AND n.nspname = 'public'`,
  );
  const present = new Set(existing.map((r) => `${String(r["relname"])}.${String(r["conname"])}`));

  const targets = constraintTargets();
  const missing = targets.filter(
    ({ target }) => !present.has(`${target.table}.${constraintName(target)}`),
  );
  if (missing.length === 0) {
    report("PASS", "every registered CHECK constraint exists", `${targets.length} constraints`);
  } else {
    report(
      "FAIL",
      "every registered CHECK constraint exists",
      `${missing.length} missing: ${missing.map(({ target }) => `${target.table}.${target.column}`).join(", ")}`,
    );
  }

  /* ---- guards 0003 owns ---- */

  const guards: [string, string, string][] = [
    [
      "exclusion constraint blocks double-booking",
      `SELECT conname FROM pg_constraint WHERE contype = 'x'
         AND conname = 'ex_resource_bookings_no_overlap'`,
      "ex_resource_bookings_no_overlap",
    ],
    [
      "audit_logs append-only trigger installed",
      `SELECT tgname FROM pg_trigger
         WHERE tgname = 'trg_audit_logs_append_only' AND NOT tgisinternal`,
      "trg_audit_logs_append_only",
    ],
    [
      "btree_gist extension present",
      `SELECT extname FROM pg_extension WHERE extname = 'btree_gist'`,
      "btree_gist",
    ],
    [
      "inbound-admission partial index present",
      `SELECT indexname FROM pg_indexes
         WHERE schemaname = 'public' AND indexname = 'idx_admissions_inbound'`,
      "idx_admissions_inbound",
    ],
  ];

  for (const [name, sql, expectedValue] of guards) {
    const rows = await select(rawPrisma, sql);
    const key = Object.keys(rows[0] ?? {})[0];
    const value = key ? String(rows[0]?.[key]) : undefined;
    if (value === expectedValue) report("PASS", name, value ?? "");
    else report("FAIL", name, `not found (expected ${expectedValue})`);
  }
}

/* ── 2. the tenant resolver fails loudly ───────────────────────────────────── */

async function checkResolverRaises(): Promise<void> {
  // 1. The resolver itself, called as the application role, with the GUC
  //    genuinely unset. Independent of whether any table holds rows, so this is
  //    the check that cannot be fooled — and it doubles as proof that the role
  //    switch works and that `hms_app` may execute the function at all.
  const direct = await inRollback(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE ${APP_DB_ROLE}`);
    try {
      await tx.$queryRaw`SELECT app.current_facility()`;
      return { raised: false, detail: "returned a value instead of raising" };
    } catch (err) {
      if (isTenantResolverError(err)) return { raised: true, detail: reason(err) };
      throw err;
    }
  });

  if (direct.raised) {
    report("PASS", "tenant resolver raises without a tenant context", "app.current_facility() refused");
  } else {
    report("FAIL", "tenant resolver raises without a tenant context", direct.detail);
  }

  // 2. The same refusal seen through a policy, which is how it reaches the app.
  //
  //    A row has to exist first. PostgreSQL evaluates a policy per ROW, so on an
  //    empty table `SELECT count(*)` returns 0 without ever invoking the
  //    resolver — the naive check therefore "passes" on a freshly migrated
  //    database while proving nothing. The README's bare
  //    `SELECT count(*) FROM patients` was true only once seeded.
  //
  //    The row is planted while still the connecting role, which bypasses row
  //    security (that is what `BYPASSRLS` means), so no tenant context is
  //    needed to create it. Then the transaction becomes `hms_app` and reads
  //    with the GUC UNSET.
  //
  //    Unset, never `set_config(..., '', ...)`: an empty string leaves the
  //    variable set, so `current_setting(..., true)` returns `''` rather than
  //    NULL and the resolver's NULL check never fires. The query would then
  //    quietly return a count of zero — a green-looking result that verified
  //    nothing.
  const viaPolicy = await inRollback(async (tx) => {
    const now = new Date();
    const facility = randomUUID();
    const slug = `verify-resolver-${randomUUID().slice(0, 8)}`;

    // UUID and timestamp parameters arrive as `text` — Prisma does not infer a
    // column's type — so they are cast explicitly.
    await tx.$executeRaw`INSERT INTO facilities (id, slug, name, "updatedAt")
      VALUES (${facility}::uuid, ${slug}, ${"Verification Resolver Facility"}, ${now}::timestamptz)`;
    await tx.$executeRaw`INSERT INTO resources (id, "facilityId", name, kind, "updatedAt")
      VALUES (${randomUUID()}::uuid, ${facility}::uuid, ${"Theatre"}, ${"Location"}, ${now}::timestamptz)`;

    await tx.$executeRawUnsafe(`SET LOCAL ROLE ${APP_DB_ROLE}`);

    try {
      await tx.$queryRaw`SELECT count(*) FROM resources`;
      return { raised: false, detail: "returned a count instead of raising" };
    } catch (err) {
      if (isTenantResolverError(err)) return { raised: true, detail: reason(err) };
      throw err;
    }
  });

  if (viaPolicy.raised) {
    report("PASS", "a policy refuses a query with no tenant context", "SELECT count(*) refused with one row present");
  } else {
    report("FAIL", "a policy refuses a query with no tenant context", viaPolicy.detail);
  }
}

/* ── 3. isolation, both directions ─────────────────────────────────────────── */

async function checkIsolation(): Promise<void> {
  const outcome = await inRollback(async (tx) => {
    const facilityA = randomUUID();
    const facilityB = randomUUID();
    const suffix = randomUUID().slice(0, 8);
    const resourceA = randomUUID();
    const resourceB = randomUUID();
    const now = new Date();

    // `$executeRaw` has no call form — only the tagged-template one. UUID and
    // timestamp parameters arrive as `text`, so they are cast explicitly.
    await tx.$executeRaw`INSERT INTO facilities (id, slug, name, "updatedAt")
      VALUES (${facilityA}::uuid, ${`verify-a-${suffix}`}, ${"Verification Facility A"}, ${now}::timestamptz)`;
    await tx.$executeRaw`INSERT INTO facilities (id, slug, name, "updatedAt")
      VALUES (${facilityB}::uuid, ${`verify-b-${suffix}`}, ${"Verification Facility B"}, ${now}::timestamptz)`;
    await tx.$executeRaw`INSERT INTO resources (id, "facilityId", name, kind, "updatedAt")
      VALUES (${resourceA}::uuid, ${facilityA}::uuid, ${"Theatre A"}, ${"Location"}, ${now}::timestamptz)`;
    await tx.$executeRaw`INSERT INTO resources (id, "facilityId", name, kind, "updatedAt")
      VALUES (${resourceB}::uuid, ${facilityB}::uuid, ${"Theatre B"}, ${"Location"}, ${now}::timestamptz)`;

    // The rows are planted as the connecting role, which bypasses row security
    // — no tenant context is needed for setup, and none is faked here, because
    // a probe that quietly set the GUC would be testing its own scaffolding.
    //
    // Everything below the switch runs as the application role, which is the
    // only role the policies apply to.
    await tx.$executeRawUnsafe(`SET LOCAL ROLE ${APP_DB_ROLE}`);

    const visible = async (facility: string): Promise<string[]> => {
      await tx.$executeRaw`SELECT set_config('app.current_facility', ${facility}, true)`;
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM resources ORDER BY id`;
      return rows.map((r) => r.id);
    };

    const asA = await visible(facilityA);
    const asB = await visible(facilityB);

    // And the row-level test: asking for B's row while scoped to A must miss.
    await tx.$executeRaw`SELECT set_config('app.current_facility', ${facilityA}, true)`;
    const [leak] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM resources WHERE id = ${resourceB}::uuid`;

    return {
      asA,
      asB,
      leak: Number(leak?.n ?? -1),
      resourceA,
      resourceB,
    };
  });

  const aOnly = outcome.asA.length === 1 && outcome.asA[0] === outcome.resourceA;
  const bOnly = outcome.asB.length === 1 && outcome.asB[0] === outcome.resourceB;
  const noLeak = outcome.leak === 0;

  if (aOnly && bOnly && noLeak) {
    report("PASS", "tenant isolation, both directions", "A sees only A, B sees only B, cross-tenant read returns 0");
  } else {
    report(
      "FAIL",
      "tenant isolation, both directions",
      `asA=${outcome.asA.length} asB=${outcome.asB.length} crossTenantRows=${outcome.leak} (expected 1, 1, 0)`,
    );
  }
}

/* ── 4. audit_log is append-only ───────────────────────────────────────────── */

async function checkAuditAppendOnly(): Promise<void> {
  const setup = async (tx: Tx): Promise<{ facility: string; sequence: number }> => {
    const facility = randomUUID();
    const now = new Date();
    // Run the whole probe as the application role. The trigger would fire for
    // anyone, but this also proves the grants in 0004 actually cover INSERT —
    // a policy nobody can write under is as broken as one that never runs.
    await tx.$executeRawUnsafe(`SET LOCAL ROLE ${APP_DB_ROLE}`);
    const slug = `verify-audit-${randomUUID().slice(0, 8)}`;
    await tx.$executeRaw`INSERT INTO facilities (id, slug, name, "updatedAt")
      VALUES (${facility}::uuid, ${slug}, ${"Verification Audit Facility"}, ${now}::timestamptz)`;
    // The GUC is required before touching a policy-scoped table at all.
    await tx.$executeRaw`SELECT set_config('app.current_facility', ${facility}, true)`;
    await tx.$executeRaw`INSERT INTO audit_logs (id, "facilityId", sequence, action, "entityType", hash)
      VALUES (${randomUUID()}::uuid, ${facility}::uuid, 1, 'verify.insert', 'verification', 'probe-hash')`;
    return { facility, sequence: 1 };
  };

  // UPDATE must be refused by the trigger, not merely by a missing row.
  const updateOutcome = await inRollback(async (tx) => {
    const { sequence } = await setup(tx);
    try {
      await tx.$executeRaw`UPDATE audit_logs SET action = 'tampered' WHERE sequence = ${sequence}::bigint`;
      return { refused: false, detail: "UPDATE succeeded" };
    } catch (err) {
      if (reason(err).includes("append-only")) return { refused: true, detail: reason(err) };
      throw err;
    }
  });

  if (updateOutcome.refused) report("PASS", "audit_logs rejects UPDATE", "append-only trigger raised");
  else report("FAIL", "audit_logs rejects UPDATE", updateOutcome.detail);

  const deleteOutcome = await inRollback(async (tx) => {
    const { sequence } = await setup(tx);
    try {
      await tx.$executeRaw`DELETE FROM audit_logs WHERE sequence = ${sequence}::bigint`;
      return { refused: false, detail: "DELETE succeeded" };
    } catch (err) {
      if (reason(err).includes("append-only")) return { refused: true, detail: reason(err) };
      throw err;
    }
  });

  if (deleteOutcome.refused) report("PASS", "audit_logs rejects DELETE", "append-only trigger raised");
  else report("FAIL", "audit_logs rejects DELETE", deleteOutcome.detail);
}

/* ── 5. no double-booking ──────────────────────────────────────────────────── */

/** A valid facility + resource pair, already in the tenant's scope. */
async function seedBookingTarget(tx: Tx): Promise<{ facility: string; resource: string }> {
  const facility = randomUUID();
  const resource = randomUUID();
  const now = new Date();
  // As the application role, so the booking path is exercised under the same
  // privileges the API will have (0004), not the owner's.
  await tx.$executeRawUnsafe(`SET LOCAL ROLE ${APP_DB_ROLE}`);
  const slug = `verify-booking-${randomUUID().slice(0, 8)}`;
  await tx.$executeRaw`INSERT INTO facilities (id, slug, name, "updatedAt")
    VALUES (${facility}::uuid, ${slug}, ${"Verification Booking Facility"}, ${now}::timestamptz)`;
  await tx.$executeRaw`SELECT set_config('app.current_facility', ${facility}, true)`;
  await tx.$executeRaw`INSERT INTO resources (id, "facilityId", name, kind, "updatedAt")
    VALUES (${resource}::uuid, ${facility}::uuid, 'Theatre', 'Location', ${now}::timestamptz)`;
  return { facility, resource };
}

async function checkNoDoubleBooking(): Promise<void> {
  // Overlapping must be refused...
  const overlap = await inRollback(async (tx) => {
    const { facility, resource } = await seedBookingTarget(tx);
    await tx.$executeRaw`INSERT INTO resource_bookings (id, "facilityId", "resourceId", "startsAt", "endsAt")
      VALUES (${randomUUID()}::uuid, ${facility}::uuid, ${resource}::uuid, '2026-01-01 09:00+00', '2026-01-01 10:00+00')`;
    try {
      await tx.$executeRaw`INSERT INTO resource_bookings (id, "facilityId", "resourceId", "startsAt", "endsAt")
        VALUES (${randomUUID()}::uuid, ${facility}::uuid, ${resource}::uuid, '2026-01-01 09:30+00', '2026-01-01 10:30+00')`;
      return { refused: false, detail: "overlapping booking was accepted" };
    } catch (err) {
      if (reason(err).includes("ex_resource_bookings_no_overlap")) {
        return { refused: true, detail: reason(err) };
      }
      throw err;
    }
  });

  if (overlap.refused) report("PASS", "overlapping booking refused", "ex_resource_bookings_no_overlap raised");
  else report("FAIL", "overlapping booking refused", overlap.detail);

  // ...and back-to-back must still be allowed. A closed range would make every
  // consecutive pair in a clinic list collide on the shared instant.
  const adjacent = await inRollback(async (tx) => {
    const { facility, resource } = await seedBookingTarget(tx);
    await tx.$executeRaw`INSERT INTO resource_bookings (id, "facilityId", "resourceId", "startsAt", "endsAt")
      VALUES (${randomUUID()}::uuid, ${facility}::uuid, ${resource}::uuid, '2026-01-01 09:00+00', '2026-01-01 09:30+00')`;
    try {
      await tx.$executeRaw`INSERT INTO resource_bookings (id, "facilityId", "resourceId", "startsAt", "endsAt")
        VALUES (${randomUUID()}::uuid, ${facility}::uuid, ${resource}::uuid, '2026-01-01 09:30+00', '2026-01-01 10:00+00')`;
      return { allowed: true, detail: "" };
    } catch (err) {
      return { allowed: false, detail: reason(err) };
    }
  });

  if (adjacent.allowed) report("PASS", "back-to-back booking allowed", "09:00–09:30 then 09:30–10:00 accepted");
  else report("FAIL", "back-to-back booking allowed", adjacent.detail);
}

/* ── run ───────────────────────────────────────────────────────────────────── */

async function main(): Promise<void> {
  console.log("\nMigration verification — §6.10\n");

  await checkCatalog();
  await checkResolverRaises();
  await checkIsolation();
  await checkAuditAppendOnly();
  await checkNoDoubleBooking();

  const failed = results.filter((r) => r.status === "FAIL");
  const passed = results.filter((r) => r.status === "PASS");

  console.log(`\n  ${passed.length} passed, ${failed.length} failed\n`);

  if (failed.length > 0) {
    console.error("  FAILED:");
    for (const f of failed) console.error(`    - ${f.name}: ${f.detail}`);
    console.error("");
  }
}

main()
  .catch((err: unknown) => {
    const detail =
      err instanceof Error
        ? `${err.name}: ${err.message}\n${err.stack ?? ""}`
        : String(err);
    const meta = (err as { meta?: unknown } | null)?.meta;
    console.error("\n  verification aborted:", detail, "\n");
    if (meta !== undefined) console.error("  meta:", JSON.stringify(meta), "\n");
    process.exitCode = 1;
  })
  .finally(() => {
    void rawPrisma.$disconnect().then(() => {
      if (results.some((r) => r.status === "FAIL")) process.exitCode = 1;
    });
  });
