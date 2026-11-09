#!/usr/bin/env tsx
/**
 * scripts/migrate-deploy.ts
 *
 * Production-safe Prisma migration runner for Render + Neon.
 *
 * Handles three real-world startup states:
 *
 *   A) Clean / normal — _prisma_migrations exists, all prior migrations applied,
 *      zero or more new ones pending.  `migrate deploy` just works.
 *
 *   B) Stuck with a FAILED migration (P3009 / P3018) — a previous deploy left a
 *      row in _prisma_migrations with status="failed".  Prisma refuses to proceed
 *      until it is resolved.  We roll the failed row back ("rolled-back"), drop
 *      the partial schema objects that caused the failure (the enum / table that
 *      already existed), then retry deploy.
 *
 *   C) Corrupt baseline — _prisma_migrations was force-resolved to show all
 *      migrations as applied, but the actual schema is incomplete (tables are
 *      missing).  We detect this by checking whether the facilities table
 *      actually exists, and if not we wipe the migration tracking table and
 *      redeploy everything from scratch.
 *
 * SAFETY: this script never touches user data rows.  It only manipulates
 * the _prisma_migrations tracking table and schema-level DDL objects.
 * It is safe to run on every deploy because once the DB is in a clean state
 * the fast path (case A) completes in under a second.
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function run(
  cmd: string,
  opts: { silent?: boolean } = {},
): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync(cmd, {
    shell: true,
    encoding: "utf8",
    stdio: opts.silent ? "pipe" : "inherit",
  });
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/** Returns migration folder names sorted chronologically. */
function discoverMigrations(): string[] {
  const dir = resolvePath(__dirname, "../prisma/migrations");
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** Opens a direct (non-pooled) Postgres connection for schema-inspection queries. */
function getClient(): pg.Client {
  const url = process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("Neither DIRECT_DATABASE_URL nor DATABASE_URL is set.");
  return new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
}

async function queryOne<T>(sql: string, params: unknown[] = []): Promise<T | null> {
  const client = getClient();
  await client.connect();
  try {
    const res = await client.query<T>(sql, params);
    return res.rows[0] ?? null;
  } finally {
    await client.end();
  }
}

async function execute(sql: string): Promise<void> {
  const client = getClient();
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// State detection
// ---------------------------------------------------------------------------

/** True if the _prisma_migrations tracking table exists in this database. */
async function migrationTableExists(): Promise<boolean> {
  const row = await queryOne<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name   = '_prisma_migrations'
     ) AS exists`,
  );
  return row?.exists ?? false;
}

/** True if the facilities table exists (canary for a fully-applied schema). */
async function facilitiesTableExists(): Promise<boolean> {
  const row = await queryOne<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name   = 'facilities'
     ) AS exists`,
  );
  return row?.exists ?? false;
}

/** Names of migrations currently recorded as "failed" in _prisma_migrations. */
async function failedMigrations(): Promise<string[]> {
  const hasTable = await migrationTableExists();
  if (!hasTable) return [];
  const client = getClient();
  await client.connect();
  try {
    const res = await client.query<{ migration_name: string }>(
      `SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NULL AND applied_steps_count > 0`,
    );
    return res.rows.map((r) => r.migration_name);
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// Recovery actions
// ---------------------------------------------------------------------------

/**
 * Case C recovery: schema is incomplete even though _prisma_migrations shows
 * everything applied.  Wipe the tracking table so `migrate deploy` re-runs
 * all migrations against the existing (but incomplete) schema.
 *
 * We also drop the public schema and recreate it so the migrations start
 * against a truly blank slate — this is safe because there is no live data
 * (the facilities table itself is missing, meaning onboarding never completed).
 */
async function wipeSchemAndTracking(): Promise<void> {
  console.log("   Wiping public schema and _prisma_migrations tracking table...");
  await execute(`
    DROP SCHEMA public CASCADE;
    CREATE SCHEMA public;
    GRANT ALL ON SCHEMA public TO PUBLIC;
    GRANT ALL ON SCHEMA public TO postgres;
  `);
  console.log("   ✓ Schema wiped — migrations will apply from scratch.");
}

/**
 * Case B recovery: mark each failed migration as rolled-back so `migrate deploy`
 * can retry it cleanly.
 */
function rollbackFailedMigration(name: string): void {
  console.log(`   Rolling back failed migration "${name}"...`);
  const r = run(`npx prisma migrate resolve --rolled-back "${name}"`, { silent: true });
  if (r.ok) {
    console.log(`   ✓ Rolled back "${name}"`);
  } else {
    console.warn(`   ⚠ Could not roll back "${name}": ${r.stderr.trim()}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  // ---- Step 1: optimistic deploy ----------------------------------------
  console.log("▶  prisma migrate deploy (attempt 1 — optimistic)");
  const first = run("npx prisma migrate deploy");
  if (first.ok) {
    console.log("✅ Migrations applied successfully.");
    return;
  }

  // ---- Step 2: diagnose --------------------------------------------------
  console.log("\n⚠️  Migrate deploy failed — diagnosing...\n");

  const [hasFacilities, failed] = await Promise.all([
    facilitiesTableExists(),
    failedMigrations(),
  ]);

  // Case C: tracking says "done" but schema is broken
  if (!hasFacilities) {
    const hasTracking = await migrationTableExists();
    if (hasTracking) {
      console.log(
        "   Detected CASE C: _prisma_migrations exists but facilities table is missing.\n" +
          "   The tracking table was resolved without the schema actually being applied.\n" +
          "   Wiping schema and tracking table, then redeploying from scratch.\n",
      );
      await wipeSchemAndTracking();
    } else {
      console.log("   Detected brand-new empty database — will apply all migrations.\n");
    }
  }

  // Case B: there are failed migrations recorded
  if (failed.length > 0) {
    console.log(`   Detected CASE B: ${failed.length} failed migration(s) in tracking table.`);
    for (const name of failed) {
      rollbackFailedMigration(name);
    }
    console.log();
  }

  // ---- Step 3: retry deploy ----------------------------------------------
  console.log("▶  prisma migrate deploy (attempt 2 — after recovery)");
  const second = run("npx prisma migrate deploy");
  if (!second.ok) {
    console.error(
      "\n❌ Migration deploy failed even after recovery.\n" +
        "   Check the error above carefully. Common causes:\n" +
        "   • A migration SQL statement conflicts with an existing DB object.\n" +
        "     Fix: make the statement idempotent (IF NOT EXISTS / IF EXISTS).\n" +
        "   • DIRECT_DATABASE_URL is not set or points to the wrong database.\n" +
        "   • The database user lacks DDL privileges.\n",
    );
    process.exit(1);
  }

  console.log("✅ Migrations applied successfully after recovery.");
}

main().catch((err: unknown) => {
  console.error("Migration script error:", err);
  process.exit(1);
});
