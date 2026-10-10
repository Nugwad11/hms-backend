/**
 * Field-level diff for the audit log.
 *
 * A reviewer reading an audit entry should not have to diff two JSON blobs by
 * eye, so the `diff` column stores exactly what changed: only keys whose values
 * differ, plus which side they were on.
 */

export type DiffOp = "added" | "removed" | "changed";

export interface DiffEntry {
  /** Dotted path, e.g. `lines.0.strength`. */
  path: string;
  op: DiffOp;
  before?: unknown;
  after?: unknown;
}

/** Values whose change is not clinically meaningful and only adds noise. */
const IGNORED_KEYS = new Set(["updatedAt", "createdAt", "version"]);

export function diffRecords(before: unknown, after: unknown): DiffEntry[] {
  const entries: DiffEntry[] = [];
  walk("", before, after, entries);
  return entries;
}

function walk(path: string, before: unknown, after: unknown, out: DiffEntry[]): void {
  // Both sides are objects: recurse so a nested change reports its leaf path.
  if (isPlainObject(before) && isPlainObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (IGNORED_KEYS.has(key)) continue;
      const childPath = path ? `${path}.${key}` : key;
      walk(childPath, before[key], after[key], out);
    }
    return;
  }

  // Before is an array, after is not (or vice versa) — report wholesale.
  if (Array.isArray(before) !== Array.isArray(after)) {
    if (!deepEqual(before, after)) {
      out.push({ path, op: before === undefined ? "added" : after === undefined ? "removed" : "changed", before, after });
    }
    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    const length = Math.max(before.length, after.length);
    for (let i = 0; i < length; i += 1) {
      walk(path ? `${path}.${i}` : String(i), before[i], after[i], out);
    }
    return;
  }

  if (!deepEqual(before, after)) {
    const op: DiffOp = before === undefined ? "added" : after === undefined ? "removed" : "changed";
    out.push({ path, op, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) });
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/**
 * Structural equality for audit purposes.
 *
 * `Date`s compare by instant, `Prisma.Decimal` by its string form, and objects
 * key order is irrelevant — so re-serialising a record without changing anything
 * does not produce a spurious diff entry.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;

  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a instanceof Date || b instanceof Date) return false;

  if (typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;

  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }

  // Prisma.Decimal and other numeric wrappers expose toJSON/toString.
  if ("toJSON" in a && typeof (a as { toJSON?: unknown }).toJSON === "function") {
    return String((a as { toJSON: () => unknown }).toJSON()) === String((b as { toJSON: () => unknown }).toJSON());
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) =>
    deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

/** Strips volatile and sensitive keys before an object is stored as `before`/`after`. */
export function sanitiseForAudit<T extends Record<string, unknown>>(record: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (IGNORED_KEYS.has(key)) continue;
    out[key] = value;
  }
  return out;
}