/**
 * Guards the domain → column map against the schema and the registry.
 *
 * Three ways this can go wrong, all of them silent until production:
 *   1. a column is renamed, so a CHECK targets something that no longer exists
 *   2. a vocabulary is added to the registry but never given a column
 *   3. a vocabulary-neutral column (`patients.state` is an ADDRESS state) gets
 *      swept into a constraint by a name-based sweep
 * These tests fail the gate for all three.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { STATUS_REGISTRY, type StatusDomainKey } from "./status-registry.js";
import {
  STATUS_CONSTRAINTS,
  constraintName,
  constraintTargets,
  renderCheckConstraint,
  renderCheckConstraints,
  renderStatusConstraintBlock,
  unconstrainedDomainKeys,
  unconstrainedReason,
} from "./status-constraints.js";

/* ── minimal schema reader ─────────────────────────────────────────────────── */

const schema = readFileSync(
  fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)),
  "utf8",
);

/** The generated DDL — what PostgreSQL was actually asked to create. */
const initSql = readFileSync(
  fileURLToPath(new URL("../../prisma/migrations/0001_init/migration.sql", import.meta.url)),
  "utf8",
);

/** `model Foo { … }` → the `@@map` table name and its set of scalar columns. */
function readModels(): Map<string, { table: string; columns: Set<string> }> {
  // Prisma names the column after the field unless the field carries @map —
  // there is NO default snake_case translation. Deriving one made this test
  // tautological: the registry wrote snake_case, this derived snake_case, both
  // agreed with each other and neither matched the DDL in 0001_init. That is
  // how 11 wrong column names reached migration 0002 unnoticed.
  const toColumn = (field: string): string => field;

  const models = new Map<string, { table: string; columns: Set<string> }>();
  for (const [, name, body] of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    if (!name || !body) continue;
    const columns = new Set<string>();
    for (const line of body.split("\n")) {
      const field = /^\s+(\w+)\s+(?:String|Int|Boolean|Decimal|DateTime|Json)\b/.exec(line)?.[1];
      if (!field) continue;
      columns.add(/@map\("(\w+)"\)/.exec(line)?.[1] ?? toColumn(field));
    }
    models.set(name, { table: /@@map\("(\w+)"\)/.exec(body)?.[1] ?? name, columns });
  }
  return models;
}

const MODELS = readModels();
const tablesByName = new Map([...MODELS.values()].map((m) => [m.table, m]));

/* ── 1. every guarded column exists ────────────────────────────────────────── */

describe("STATUS_CONSTRAINTS against schema.prisma", () => {
  it("targets at least one column", () => {
    expect(constraintTargets().length).toBeGreaterThan(30);
  });

  it("names a table that exists", () => {
    const missing = constraintTargets()
      .map(({ target }) => target.table)
      .filter((t) => !tablesByName.has(t));
    expect([...new Set(missing)]).toEqual([]);
  });

  it("names a column that exists on that table", () => {
    const missing = constraintTargets()
      .filter(({ target }) => !tablesByName.get(target.table)?.columns.has(target.column))
      .map(({ target }) => `${target.table}.${target.column}`);
    expect(missing).toEqual([]);
  });

  it("agrees with the column each registry entry records", () => {
    // Catches a typo such as mapping `prescription_written_via` onto `ordered_via`.
    const mismatched = constraintTargets()
      .filter(({ domain, target }) => target.column !== STATUS_REGISTRY[domain].column)
      .map(({ domain, target }) => `${domain} → ${target.table}.${target.column}`);
    expect(mismatched).toEqual([]);
  });

  it("does not guard the same column twice", () => {
    const keys = constraintTargets().map(({ target }) => `${target.table}.${target.column}`);
    expect(keys).toHaveLength(new Set(keys).size);
  });
});

/* ── 1b. every guarded column exists in the DDL PostgreSQL actually got ────── */

describe("STATUS_CONSTRAINTS against 0001_init/migration.sql", () => {
  /**
   * Ground truth.
   *
   * The schema-derived check above can only ever confirm an assumption shared
   * by both sides of the comparison. When it derived snake_case columns and
   * the registry supplied snake_case columns, all 37 targets passed while 11
   * of them named a column PostgreSQL does not have — `prisma migrate deploy`
   * was the first thing to notice. The generated DDL has no such blind spot.
   */
  const ddlColumns = new Map<string, Set<string>>();
  for (const [, table, body] of initSql.matchAll(/CREATE TABLE "(\w+)" \(([\s\S]*?)\n\)/g)) {
    if (!table || !body) continue;
    const columns = new Set<string>();
    for (const [, column] of body.matchAll(/^\s+"(\w+)"/gm)) if (column) columns.add(column);
    ddlColumns.set(table, columns);
  }

  it("reads every table out of the DDL", () => {
    expect(ddlColumns.size).toBeGreaterThan(60);
  });

  it("names a column the DDL actually declares", () => {
    const missing = constraintTargets()
      .filter(({ target }) => !ddlColumns.get(target.table)?.has(target.column))
      .map(({ target }) => `${target.table}.${target.column}`);
    expect(missing).toEqual([]);
  });

  it("keeps the guard on a table the DDL created", () => {
    const missing = [...new Set(constraintTargets().map(({ target }) => target.table))].filter(
      (table) => !ddlColumns.has(table),
    );
    expect(missing).toEqual([]);
  });
});

/* ── 2. every vocabulary is placed or explicitly exempt ────────────────────── */

describe("coverage", () => {
  it("maps or exempts every registry domain", () => {
    const unmapped = unconstrainedDomainKeys().filter((d) => !unconstrainedReason(d));
    expect(unmapped).toEqual([]);
  });

  it("only ever exempts a domain that is not also mapped", () => {
    const both = unconstrainedDomainKeys().filter(
      (d) => Object.hasOwn(STATUS_CONSTRAINTS, d) && unconstrainedReason(d) !== undefined,
    );
    expect(both).toEqual([]);
  });

  it("exempts exactly the EWS band", () => {
    // ADR-013: derived on read, never persisted.
    expect(unconstrainedDomainKeys()).toEqual(["ews_level_label"]);
  });
});

/* ── 3. vocabulary-neutral columns stay unguarded ─────────────────────────── */

describe("columns that must never be constrained", () => {
  const guarded = new Set(constraintTargets().map(({ target }) => `${target.table}.${target.column}`));

  it.each([
    // Geographic state in an address — sits between `city` and `country`.
    "facilities.state",
    "patients.state",
    // No documented vocabulary; left unset and unconstrained.
    "notifications.severity",
    "external_referral_imports.status",
    "referral_import_batches.status",
    // Free text by contract (lib/types.ts types these as `string`).
    "patients.blood_group",
    "attachments.category",
    "procedure_requests.category",
    "procedure_types.category",
    "lab_tests.method",
    "drug_stock_moves.reason",
    "write_offs.reason",
    "payments.method",
    // Removed outright when the invented vocabulary was deleted.
    "clinics.kind",
    "wards.category",
    "admissions.state",
    "invoices.state",
    "imaging_requests.priority",
    "special_events.category",
    "special_events.severity",
  ])("does not guard %s", (column) => {
    expect(guarded.has(column)).toBe(false);
  });

  it("no longer carries the invented columns", () => {
    // Assert the schema itself, so a re-added column fails here rather than
    // quietly reappearing in the guarded set above.
    for (const [table, column] of [
      ["clinics", "kind"],
      ["wards", "category"],
      ["admissions", "state"],
      ["invoices", "state"],
      ["imaging_requests", "priority"],
      ["special_events", "category"],
      ["special_events", "severity"],
    ] as const) {
      expect(tablesByName.get(table)?.columns.has(column) ?? false).toBe(false);
    }
  });

  it("guards `priority` only where the contract defines it", () => {
    // LabRequest has priority; ImagingRequest never did.
    expect(guarded.has("lab_requests.priority")).toBe(true);
    expect(guarded.has("imaging_requests.priority")).toBe(false);
  });
});

/* ── 4. wire-format fidelity ───────────────────────────────────────────────── */

describe("status strings are wire format (§0.2)", () => {
  it("keeps lab 'Open Request' and imaging 'Open request' distinct", () => {
    const lab = renderCheckConstraint("lab_state", { table: "lab_requests", column: "state" });
    const imaging = renderCheckConstraint("imaging_state", {
      table: "imaging_requests",
      column: "state",
    });
    expect(lab).toContain("'Open Request'");
    expect(lab).not.toContain("'Open request'");
    expect(imaging).toContain("'Open request'");
    expect(imaging).not.toContain("'Open Request'");
  });

  it("gives the three `ordered_via` columns their own vocabularies", () => {
    const lab = renderCheckConstraint("lab_ordered_via", {
      table: "lab_requests",
      column: "ordered_via",
    });
    const imaging = renderCheckConstraint("imaging_ordered_via", {
      table: "imaging_requests",
      column: "ordered_via",
    });
    const procedure = renderCheckConstraint("procedure_ordered_via", {
      table: "procedure_requests",
      column: "ordered_via",
    });
    expect(lab).toContain("'Laboratory module'");
    expect(imaging).toContain("'Imaging module'");
    expect(procedure).toContain("'Procedure module'");
    // Procedure ordering has no Chart/SOAP path.
    expect(procedure).not.toContain("Chart/SOAP");
  });

  it("routes `written_via` to the prescriptions column, not `ordered_via`", () => {
    const sql = renderCheckConstraint("prescription_written_via", {
      table: "prescriptions",
      column: "written_via",
    });
    expect(sql).toContain('"ck_prescriptions_written_via"');
    expect(sql).toContain("'Encounter Chart/SOAP'");
  });
});

/* ── 5. emitted SQL ────────────────────────────────────────────────────────── */

describe("rendered DDL", () => {
  it("emits one ALTER TABLE per guarded column", () => {
    const sql = renderCheckConstraints();
    expect(sql.split("\n")).toHaveLength(constraintTargets().length);
    expect(sql).not.toContain("ews_label");
  });

  it("round-trips every registry value through the quoting", () => {
    // Proves the emitted list holds exactly the registry's values — no value
    // silently dropped or duplicated by the escaping, which is what makes this
    // safe to emit as SQL nobody reads by hand.
    for (const { domain, target } of constraintTargets()) {
      const sql = renderCheckConstraint(domain, target);
      // `… IN (…));` — one paren closes the list, one closes CHECK.
      const inner = /IN \((.*)\)\);$/.exec(sql)?.[1];
      expect(inner, domain).toBeDefined();
      const rendered = (inner as string).split(", ");
      const expected = STATUS_REGISTRY[domain].values.map((v) => `'${v.replace(/'/g, "''")}'`);
      expect(rendered, domain).toEqual(expected);
    }
  });

  it("produces unique constraint names within PostgreSQL's 63-byte limit", () => {
    const names = constraintTargets().map(({ target }) => constraintName(target));
    expect(names).toHaveLength(new Set(names).size);
    for (const name of names) expect(name.length).toBeLessThanOrEqual(63);
  });

  it("starts the migration block with provenance", () => {
    const block = renderStatusConstraintBlock();
    expect(block.startsWith("-- GENERATED FILE")).toBe(true);
    expect(block).toContain("npm run db:generate");
    expect(block.endsWith("\n")).toBe(true);
  });
});

/* ── 7. the checked-in migration cannot drift from the registry ────────────── */

describe("prisma/migrations/0002_status_checks/migration.sql", () => {
  const path = fileURLToPath(
    new URL("../../prisma/migrations/0002_status_checks/migration.sql", import.meta.url),
  );

  it("exists", () => {
    expect(existsSync(path)).toBe(true);
  });

  it("matches what the generator produces, byte for byte", () => {
    // The whole point of generating this file: validation, the database and the
    // documentation all read STATUS_REGISTRY, so they cannot disagree. A hand
    // edit to the SQL — or a vocabulary change without a regenerate — fails here.
    expect(readFileSync(path, "utf8")).toBe(renderStatusConstraintBlock());
  });

  it("contains no column the registry does not define", () => {
    const sql = readFileSync(path, "utf8");
    const expected = new Set(constraintTargets().map(({ target }) => constraintName(target)));
    const emitted = [...sql.matchAll(/ADD CONSTRAINT "(\w+)"/g)].map((m) => m[1] ?? "");
    expect(emitted.sort()).toHaveLength(expected.size);
    for (const name of emitted) expect(expected.has(name)).toBe(true);
  });
});

describe("registry", () => {
  it("has no duplicate values within a domain", () => {
    for (const domain of Object.keys(STATUS_REGISTRY) as StatusDomainKey[]) {
      const { values } = STATUS_REGISTRY[domain];
      expect(values).toHaveLength(new Set(values).size);
    }
  });

  it("declares an initial state only for stateful domains", () => {
    for (const domain of Object.keys(STATUS_REGISTRY) as StatusDomainKey[]) {
      const { values } = STATUS_REGISTRY[domain];
      const entry = STATUS_REGISTRY[domain] as { stateful: boolean; initial?: string };
      if (entry.initial !== undefined) {
        expect(entry.stateful).toBe(true);
        expect(values as readonly string[]).toContain(entry.initial);
      }
    }
  });
});
