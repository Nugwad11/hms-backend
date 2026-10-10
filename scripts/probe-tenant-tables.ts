/**
 * Lists every table carrying `facility_id`, i.e. the candidate RLS set.
 *
 * Run before writing the RLS policies: a table that is read BEFORE a tenant is
 * chosen (session validation, role load at login) cannot be policy-scoped,
 * because `app.current_facility` is not set yet. Those must be exempted or
 * nobody can sign in.
 *
 *     npx tsx scripts/probe-tenant-tables.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const schema = readFileSync(fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url)), "utf8");

const rows: string[] = [];
for (const [, name, body] of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
  if (!name || !body) continue;
  if (!/^\s+facilityId\s+String\b/m.test(body)) continue;
  const table = /@@map\("(\w+)"\)/.exec(body)?.[1] ?? name;
  rows.push([table, name].join("  "));
}

console.log(`${rows.length} tables carry facility_id\n`);
console.log(rows.sort().join("\n"));
