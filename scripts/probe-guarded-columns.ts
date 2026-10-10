/**
 * Second-pass probe: lists EVERY scalar column whose name looks like a closed
 * vocabulary, with the model it belongs to, so that the CHECK-constraint map
 * can be written deliberately and any column the registry fails to cover is
 * visible rather than silently unguarded.
 *
 *     npx tsx scripts/probe-guarded-columns.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const schema = readFileSync(fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url)), "utf8");
const lines = schema.split("\n");

/** Field names that smell like a closed set. Presence ⇒ "needs a vocabulary". */
const SUSPECT = new Set([
  "state", "status", "category", "kind", "reason", "priority", "severity", "type",
  "direction", "origin", "flag", "avpu", "sex", "gender", "bloodGroup", "referralScope",
  "dischargeType", "appointmentType", "noteType", "writtenVia", "orderedVia", "referredTo",
  "lmpSource", "ewsLabel", "billingChoice", "billingProfile", "method", "paymentMethod",
  "documentType", "channel", "outcome", "result", "shift",
]);

let model = "";
let table = "";
const rows: string[] = [];

for (const [i, line] of lines.entries()) {
  const m = /^model\s+(\w+)\s*\{/.exec(line);
  if (m?.[1]) {
    model = m[1];
    table = "";
  }
  const map = /@@map\("(\w+)"\)/.exec(line);
  if (map?.[1]) table = map[1];

  const f = /^\s+(\w+)\s+(String|Int|Decimal)\b(.*)$/.exec(line);
  const field = f?.[1];
  if (!field || !SUSPECT.has(field)) continue;

  const mapped = /@map\("(\w+)"\)/.exec(line)?.[1];
  // Prisma keeps the field name as the column unless @map overrides it.
  const col = mapped ?? field;
  const def = /@default\("([^"]*)"\)/.exec(line)?.[1];
  const required = !/\?(\s|$)/.test(f?.[3] ?? "");

  rows.push(
    [
      String(i + 1).padStart(5),
      model.padEnd(26),
      (table || model).padEnd(28),
      field.padEnd(16),
      col.padEnd(18),
      (def ?? "—").padEnd(16),
      required ? "not null" : "nullable",
    ].join(" "),
  );
}

console.log("   line model                       table                         field            column            default          null");
console.log("=".repeat(130));
console.log(rows.join("\n"));
console.log("=".repeat(130));
console.log(`${rows.length} suspicious columns across ${new Set(rows.map((r) => r.split(" ")[1])).size} models`);
