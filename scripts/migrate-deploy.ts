#!/usr/bin/env tsx
/**
 * scripts/migrate-deploy.ts
 *
 * Production-safe Prisma migration runner.
 *
 * Problem: When a Neon / Postgres database already has schema objects (types,
 * tables, functions) from a previous deployment that pre-dates Prisma's
 * migration tracking, `prisma migrate deploy` will fail with one of:
 *
 *   P3009  — found a failed migration in _prisma_migrations; nothing else runs
 *   P3018  — a specific migration SQL statement failed (42710 "already exists")
 *
 * This script handles both scenarios:
 *
 *   Step 1  Run `prisma migrate deploy` normally.
 *   Step 2  If it fails, attempt to `migrate resolve --applied` on every known
 *           migration. The resolve command only succeeds on migrations that are
 *           in a "failed" state; already-successfully-applied or not-yet-known
 *           migrations will error (we catch and ignore that).
 *   Step 3  Retry `prisma migrate deploy`. At this point every previously-failed
 *           migration is marked applied and new ones (if any) run normally.
 *
 * This is idempotent: once the database is in a clean state (all migrations
 * tracked as applied), Step 1 succeeds and Steps 2–3 are skipped.
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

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

/** Returns migration folder names in chronological order from the filesystem. */
function discoverMigrations(): string[] {
  const migrationsDir = resolvePath(__dirname, "../prisma/migrations");
  try {
    return readdirSync(migrationsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const prismaCmd = "npx prisma";

  // ---- Step 1: optimistic deploy ----------------------------------------
  console.log("▶  prisma migrate deploy (attempt 1)");
  const first = run(`${prismaCmd} migrate deploy`);
  if (first.ok) {
    console.log("✅ Migrations applied successfully.");
    return;
  }

  // ---- Step 2: baseline failed migrations --------------------------------
  console.log(
    "\n⚠️  Initial migrate deploy failed — checking for failed / untracked migrations...\n",
  );

  const migrations = discoverMigrations();
  if (migrations.length === 0) {
    console.error("❌ No migration folders found under prisma/migrations. Cannot proceed.");
    process.exit(1);
  }

  console.log(`   Found ${migrations.length} local migration(s): ${migrations.join(", ")}\n`);

  let resolved = 0;
  for (const name of migrations) {
    const r = run(`${prismaCmd} migrate resolve --applied "${name}"`, { silent: true });
    if (r.ok) {
      console.log(`   ✓ Resolved "${name}" as applied`);
      resolved++;
    }
    // Error here is expected (migration already applied cleanly, or not yet
    // known) — we do not log it because it's noise in the normal path.
  }

  if (resolved === 0) {
    console.log(
      "   No failed migrations found to resolve.\n" +
        "   The failure may be unrelated to the baseline problem.\n" +
        "   Re-running deploy to surface the real error...\n",
    );
  } else {
    console.log(`\n   Resolved ${resolved} migration(s) as applied.\n`);
  }

  // ---- Step 3: retry deploy ----------------------------------------------
  console.log("▶  prisma migrate deploy (attempt 2)");
  const second = run(`${prismaCmd} migrate deploy`);
  if (!second.ok) {
    console.error(
      "\n❌ Migration deploy failed even after resolving known failures.\n" +
        "   This likely means a NEW migration has SQL that conflicts with the\n" +
        "   existing database state.  Review the migration SQL and either:\n" +
        "     a) Make the new migration idempotent (use IF NOT EXISTS / IF EXISTS), or\n" +
        "     b) Drop the conflicting object manually, then re-deploy.\n",
    );
    process.exit(1);
  }

  console.log("✅ Migrations applied successfully after baseline resolution.");
}

main().catch((err: unknown) => {
  console.error("Migration script error:", err);
  process.exit(1);
});
