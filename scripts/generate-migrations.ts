/**
 * Emits the generated migrations. Offline — needs no database connection.
 *
 *   npm run db:generate
 *
 * Why not `prisma migrate dev`: that command needs a SHADOW database to diff
 * against, and Neon does not permit `CREATE DATABASE`. `prisma migrate diff
 * --from-empty` is purely a schema-to-schema translation, so the whole
 * migration set can be produced on a laptop with no server and applied later
 * with `prisma migrate deploy`.
 *
 * Layout:
 *   0001_init             — tables, indexes, foreign keys. Fully generated.
 *   0002_status_checks    — CHECK constraints. Generated from the registry.
 *   0003_tenancy_and_guards — RLS, triggers, exclusion constraint, partial
 *                             indexes. Hand-written, because Prisma cannot
 *                             express any of it.
 *
 * Re-running is idempotent: each generated file is overwritten with identical
 * bytes, and `status-constraints.test.ts` fails if the checked-in file ever
 * differs from what this script produces.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { constraintTargets, renderStatusConstraintBlock } from "../src/shared/status-constraints.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(root, "prisma", "migrations");

/** Resolve the locally installed Prisma CLI without going through a shell. */
const prismaCli = join(root, "node_modules", "prisma", "build", "index.js");

function runPrisma(args: string[]): string {
  return execFileSync(process.execPath, [prismaCli, ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    // Prisma writes its progress banner to stderr; stdout is the SQL.
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function write(path: string, contents: string, banner: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  writeFileSync(path, contents, "utf8");
  const verb = existing === contents ? "unchanged" : existing ? "updated" : "created";
  console.log(`  ${verb.padEnd(9)} ${banner}`);
}

/* ── 0001_init ─────────────────────────────────────────────────────────────── */

console.log("\n0001_init — tables, indexes, foreign keys");
const initSql = runPrisma([
  "migrate",
  "diff",
  "--from-empty",
  "--to-schema-datamodel",
  join("prisma", "schema.prisma"),
  "--script",
]);

write(
  join(migrationsDir, "0001_init", "migration.sql"),
  [
    "-- GENERATED FILE — do not edit by hand.",
    "-- Source: prisma/schema.prisma",
    "-- Regenerate: npm run db:generate",
    "",
    initSql.trimEnd(),
    "",
  ].join("\n"),
  "0001_init/migration.sql",
);

/* ── 0002_status_checks ────────────────────────────────────────────────────── */

const columns = constraintTargets();
const domains = new Set(columns.map((c) => c.domain)).size;
console.log(`\n0002_status_checks — ${domains} vocabularies, ${columns.length} columns`);
write(
  join(migrationsDir, "0002_status_checks", "migration.sql"),
  renderStatusConstraintBlock(),
  "0002_status_checks/migration.sql",
);

/* ── 0003 hand-written ─────────────────────────────────────────────────────── */

const handWritten = join(migrationsDir, "0003_tenancy_and_guards", "migration.sql");
if (existsSync(handWritten)) {
  console.log(`\n0003_tenancy_and_guards — left untouched (hand-written, ${readFileSync(handWritten, "utf8").length} bytes)`);
} else {
  console.log("\n0003_tenancy_and_guards — MISSING. RLS policies and triggers are not");
  console.log("generated; they must be written by hand and will not appear in a");
  console.log("schema diff. See prisma/migrations/README.md.");
}
