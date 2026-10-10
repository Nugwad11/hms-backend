/**
 * Cross-checks `STATUS_REGISTRY` against `prisma/schema.prisma`.
 *
 * A CHECK constraint needs a table as well as a column, and the registry only
 * records the column. This probe lists, for every domain, which tables actually
 * have a column of that name — so the mapping can be written down deliberately
 * rather than guessed at migration time.
 *
 *     npx tsx scripts/probe-status-constraints.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { STATUS_REGISTRY } from "../src/shared/status-registry.js";

const schema = readFileSync(
  fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url)),
  "utf8",
);

/** Prisma names the column after the field unless the field carries @map. */
const toColumnName = (field: string): string => field;

/** `model Foo { … }` blocks, with the snake_case table and column set. */
const models = new Map<string, { table: string; columns: Set<string> }>();
for (const block of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
  const name = block[1];
  const body = block[2];
  if (!name || !body) continue;
  const columns = new Set<string>();
  for (const line of body.split("\n")) {
    // Scalar fields only: relation fields also match, but every guarded column is
    // a scalar, and a false positive here is visible in the output.
    const m = /^\s+(\w+)\s+(String|Int|Boolean|Decimal|DateTime|Json)\b/.exec(line);
    if (!m?.[1]) continue;
    const mapped = /@map\("(\w+)"\)/.exec(line)?.[1];
    columns.add(mapped ?? toColumnName(m[1]));
  }
  const table = /@@map\("(\w+)"\)/.exec(body)?.[1] ?? name;
  models.set(name, { table, columns });
}

console.log("domain".padEnd(30), "column".padEnd(22), "tables with that column");
console.log("=".repeat(100));

for (const entry of Object.values(STATUS_REGISTRY)) {
  const { domain, column, values, stateful } = entry;
  const hits: string[] = [];
  for (const [name, info] of models) {
    if (info.columns.has(column)) hits.push(`${info.table}(${name})`);
  }
  console.log(
    domain.padEnd(30),
    column.padEnd(22),
    hits.length ? hits.join(", ") : "*** NO TABLE HAS THIS COLUMN ***",
  );
  console.log(
    " ".repeat(53) + `${values.length} value(s)${stateful ? ", stateful" : ""}`,
  );
}

console.log("=".repeat(100));
console.log(`${models.size} models, ${Object.keys(STATUS_REGISTRY).length} domains`);