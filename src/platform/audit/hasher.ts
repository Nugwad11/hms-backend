/**
 * Hash chain — ADR-007.
 *
 * Each audit row carries `hash = SHA-256(facilityId, sequence, prevHash, …)`, so
 * altering or removing any historical row breaks every hash after it. The nightly
 * verifier walks the chain per facility and alerts on the first break.
 *
 * `sequence` is monotonic per facility and is part of the digest, which prevents
 * a deleted row from being re-forged at a different position.
 *
 * This module is pure: no database, no clock of its own. The repository supplies
 * the previous row and the timestamp.
 */
import { createHash } from "node:crypto";

export interface AuditHashInput {
  facilityId: string;
  sequence: bigint | number;
  prevHash: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  actorId: string | null;
  /** Serialised deterministically so the digest is stable. */
  before: unknown;
  after: unknown;
  /** ISO-8601, exact to the microsecond — Postgres `timestamptz(6)`. */
  at: Date;
}

/** Genesis value. Chaining from `null` rather than "" keeps the first row honest. */
export const GENESIS_HASH = "GENESIS";

/**
 * Canonical serialisation: object keys sorted, `undefined` dropped, `Date`
 * flattened to ISO, `bigint` to string. Two structurally equal inputs always
 * produce the same JSON, which is a precondition for the chain holding.
 */
export function canonicalise(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  }
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalise).join(",")}]`;

  if (typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalise(v)}`).join(",")}}`;
  }

  // A function or symbol in an audit payload is a bug, not data. Encoding it as
  // its source text would make the hash depend on a value nobody can reproduce,
  // so it is tagged explicitly and visibly instead.
  if (typeof value === "function" || typeof value === "symbol") {
    return JSON.stringify(`[unserialisable:${typeof value}]`);
  }

  throw new TypeError(`Cannot canonicalise a value of type ${typeof value}.`);
}

export function computeAuditHash(input: AuditHashInput): string {
  // NUL cannot occur inside any JSON-encoded field, so it is an unambiguous
  // separator: "a" + "bc" and "ab" + "c" must not collide.
  const payload = [
    input.facilityId,
    String(input.sequence),
    input.prevHash ?? GENESIS_HASH,
    input.action,
    input.entityType,
    input.entityId ?? "",
    input.actorId ?? "",
    input.at.toISOString(),
    canonicalise(input.before),
    canonicalise(input.after),
  ].join("\0");

  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/* ------------------------------------------------------------ verification */

export interface ChainRow {
  sequence: bigint | number;
  action: string;
  entityType: string;
  entityId: string | null;
  actorId: string | null;
  facilityId: string;
  before: unknown;
  after: unknown;
  createdAt: Date;
  prevHash: string | null;
  hash: string;
}

export interface ChainBreak {
  sequence: string;
  kind: "hash_mismatch" | "broken_link" | "sequence_gap";
  expected: string;
  actual: string;
  detail: string;
}

export interface ChainVerification {
  facilityId: string;
  ok: boolean;
  rowsChecked: number;
  breaks: ChainBreak[];
  /** The last hash verified, i.e. the chain head. */
  headHash: string;
}

/**
 * Verifies a facility's chain.
 *
 * Checks three things per row: the recomputed hash matches, the recorded
 * `prevHash` equals the previous row's hash, and the sequence increments by one.
 * A gap means a row was deleted; a mismatch means a row was altered; a broken
 * link means a row was replaced.
 */
export function verifyChain(facilityId: string, rows: readonly ChainRow[]): ChainVerification {
  const breaks: ChainBreak[] = [];
  let previousHash: string | null = null;
  let expectedSequence: bigint | undefined;

  for (const row of rows) {
    const sequence = BigInt(row.sequence);

    if (previousHash === null && row.prevHash !== null) {
      breaks.push({
        sequence: sequence.toString(),
        kind: "broken_link",
        expected: "null (first row)",
        actual: row.prevHash,
        detail: "The first audit row must not reference a predecessor.",
      });
    } else if (previousHash !== null && row.prevHash !== previousHash) {
      breaks.push({
        sequence: sequence.toString(),
        kind: "broken_link",
        expected: previousHash,
        actual: row.prevHash ?? "null",
        detail: "This row does not chain to the row before it.",
      });
    }

    if (expectedSequence !== undefined && sequence !== expectedSequence) {
      breaks.push({
        sequence: sequence.toString(),
        kind: "sequence_gap",
        expected: expectedSequence.toString(),
        actual: sequence.toString(),
        detail: "Sequence numbers must increase by exactly one.",
      });
    }

    const recomputed = computeAuditHash({
      facilityId: row.facilityId,
      sequence: row.sequence,
      prevHash: row.prevHash,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      actorId: row.actorId,
      before: row.before,
      after: row.after,
      at: row.createdAt,
    });

    if (recomputed !== row.hash) {
      breaks.push({
        sequence: sequence.toString(),
        kind: "hash_mismatch",
        expected: recomputed,
        actual: row.hash,
        detail: "The stored hash does not match the row contents.",
      });
    }

    previousHash = row.hash;
    expectedSequence = sequence + 1n;
  }

  return {
    facilityId,
    ok: breaks.length === 0,
    rowsChecked: rows.length,
    breaks,
    headHash: previousHash ?? GENESIS_HASH,
  };
}