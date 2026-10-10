/**
 * Cursor pagination — ADR-006.
 *
 * Opaque cursors on every list endpoint. No offset pagination anywhere: offsets
 * break under concurrent writes (a row inserted before the offset silently
 * shifts the window) and cannot deep-page without rescanning.
 *
 * A cursor encodes the exact sort key of the last row returned, plus the sort
 * direction, and is base64url-encoded so the client treats it as opaque. It is
 * not encrypted — it contains no PHI beyond what the caller already sees — but
 * it IS signed-looking: tampering only produces a cursor that matches no row,
 * which the keyset predicate turns into an empty page rather than a leak.
 */
import { z } from "zod";
import { PAGINATION } from "../config/constants.js";
import { BadRequestError, ValidationError } from "../platform/errors/index.js";

/* --------------------------------------------------------------- schemas */

export const paginationQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGINATION.MAX_PAGE_SIZE)
    .default(PAGINATION.DEFAULT_PAGE_SIZE)
    .optional(),
  cursor: z.string().min(1).optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

/**
 * The response envelope for a paginated list. `total` is optional because a
 * second count query is expensive on large tables; when it is absent the UI is
 * expected to use infinite scroll rather than numbered pages.
 */
export interface Paginated<T> {
  data: T[];
  meta: {
    nextCursor: string | null;
    hasMore: boolean;
    /** Present only where a count is cheap enough to be worth it. */
    total?: number;
    limit: number;
  };
}

export function paginated<T>(
  data: T[],
  options: { nextCursor: string | null; hasMore: boolean; limit: number; total?: number },
): Paginated<T> {
  return {
    data,
    meta: {
      nextCursor: options.nextCursor,
      hasMore: options.hasMore,
      limit: options.limit,
      ...(options.total === undefined ? {} : { total: options.total }),
    },
  };
}

/* --------------------------------------------------------------- cursors */

/**
 * A cursor carries the sort key values for the row it points past.
 *
 * For a UUIDv7 primary key sorted ascending, `id` alone is sufficient and is the
 * fast path — the unique index does the rest. For a sort on a non-unique column
 * (say `recordedAt DESC`), the tiebreaker `id` must be carried too, otherwise
 * rows sharing a timestamp get skipped or repeated across pages.
 */
export interface Cursor {
  /** Sort-key values in `order` sequence. */
  values: string[];
  /** Sort direction per value; `"asc"` or `"desc"`. */
  order: Array<"asc" | "desc">;
}

const CURSOR_VERSION = 1;

type CursorEnvelope = {
  v: number;
  /** `[value, order]` pairs flattened as `[value, "asc"|"desc", …]`. */
  d: Array<string | number>;
};

/** Which side of a comparison continues the scan, given the sort direction. */
function comparisonFor(direction: "asc" | "desc"): "gt" | "lt" {
  return direction === "asc" ? "gt" : "lt";
}

export function encodeCursor(cursor: Cursor): string {
  const d: Array<string | number> = [];
  cursor.values.forEach((value, i) => {
    d.push(value, cursor.order[i] ?? "asc");
  });
  const envelope: CursorEnvelope = { v: CURSOR_VERSION, d };
  return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new BadRequestError("The pagination cursor is not valid.", {
      details: { cursor: "must be a cursor previously returned in meta.nextCursor" },
    });
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as CursorEnvelope).v !== CURSOR_VERSION ||
    !Array.isArray((parsed as CursorEnvelope).d)
  ) {
    throw new BadRequestError("The pagination cursor is not recognised.", {
      details: { cursor: "unsupported cursor version" },
    });
  }

  const flat = (parsed as CursorEnvelope).d;
  if (flat.length % 2 !== 0) {
    throw new BadRequestError("The pagination cursor is malformed.");
  }

  const values: string[] = [];
  const order: Array<"asc" | "desc"> = [];
  for (let i = 0; i < flat.length; i += 2) {
    const value = flat[i];
    const direction = flat[i + 1];
    if (typeof value !== "string" && typeof value !== "number") {
      throw new BadRequestError("The pagination cursor is malformed.");
    }
    if (direction !== "asc" && direction !== "desc") {
      throw new BadRequestError("The pagination cursor is malformed.");
    }
    values.push(String(value));
    order.push(direction);
  }

  return { values, order };
}

/** Convenience: cursor for a single-column sort on a unique key. */
export const encodeSimpleCursor = (value: string, direction: "asc" | "desc" = "asc"): string =>
  encodeCursor({ values: [value], order: [direction] });

export const decodeSimpleCursor = (raw: string): string => {
  const { values } = decodeCursor(raw);
  const first = values[0];
  if (first === undefined) throw new BadRequestError("The pagination cursor is empty.");
  return first;
};

/* ------------------------------------------------- keyset predicate spec */

/**
 * Describes the WHERE fragment and Prisma `orderBy` a list endpoint needs.
 *
 * Modules do not hand-write `OR: [...]` chains for cursors; they hand back this
 * object and the repository applies it. That keeps one implementation of the
 * keyset comparison instead of fifteen subtly different ones.
 */
export interface SortField {
  /** Prisma field name on the model. */
  field: string;
  direction: "asc" | "desc";
  /** Marks the final tiebreaker; always `id` ascending. */
  unique?: boolean;
}

export interface KeysetPagination {
  limit: number;
  orderBy: SortField[];
  /** `(tenantId) => Prisma where fragment`, or null when there is no cursor. */
  where: ((tenantWhere: Record<string, unknown>) => Record<string, unknown> | null) | null;
  /** The value the next cursor should be built from. */
  lastSortValues: () => string[];
}

export interface Sortable {
  id: string;
}

/**
 * The keyset `where` fragment for a cursor, and nothing else.
 *
 * Split out of `buildKeyset` because of an ordering problem that is easy to miss:
 * `buildKeyset` needs the rows in order to report `hasMore`, but the `where` a
 * module needs in order to *fetch* those rows cannot depend on them. Using
 * `buildKeyset` for both meant calling it twice — once with `rows: []` purely to
 * read `where` off it, which reads like a mistake and is easy to "fix" by moving
 * the fetch above it, producing a page whose cursor silently skips the tiebreaker.
 *
 * `keysetWhere` is pure in `cursor` and `orderBy`, so it can be called before the
 * query. `buildKeyset` now delegates to it, so there is still one implementation.
 *
 * The overloads are what let a caller that has already established `cursor !== undefined`
 * get a non-nullable fragment back, rather than casting away the possibility.
 */
export function keysetWhere(
  base: Record<string, unknown>,
  orderBy: readonly SortField[],
  cursor: string,
): Record<string, unknown>;
export function keysetWhere(
  base: Record<string, unknown>,
  orderBy: readonly SortField[],
  cursor: undefined,
): null;
export function keysetWhere(
  base: Record<string, unknown>,
  orderBy: readonly SortField[],
  cursor: string | undefined,
): Record<string, unknown> | null;
export function keysetWhere(
  base: Record<string, unknown>,
  orderBy: readonly SortField[],
  cursor: string | undefined,
): Record<string, unknown> | null {
  if (cursor === undefined) return null;

  const c = decodeCursor(cursor);
  if (c.values.length !== orderBy.length) {
    throw new BadRequestError("The pagination cursor does not match this sort order.", {
      details: { cursor: "cursor was issued for a different sort" },
    });
  }

  // Lexicographic comparison over the sort keys:
  //   (a, b, c) > (A, B, C)  ⇔  a > A ∨ (a = A ∧ b > B) ∨ (a = A ∧ b = B ∧ c > C)
  // Disjunction of conjunctions, built right to left. Direction is per-column, so
  // `recordedAt DESC` followed by `id ASC` works.
  const branches: Record<string, unknown>[] = [];

  for (let i = 0; i < orderBy.length; i += 1) {
    const spec = orderBy[i];
    const cursorValue = c.values[i];
    if (!spec || cursorValue === undefined) continue;

    const eqSoFar: Record<string, unknown> = {};
    for (let j = 0; j < i; j += 1) {
      const prior = orderBy[j];
      const priorValue = c.values[j];
      if (prior && priorValue !== undefined) eqSoFar[prior.field] = priorValue;
    }

    branches.push({
      AND: [eqSoFar, { [spec.field]: { [comparisonFor(c.order[i] ?? spec.direction)]: cursorValue } }],
    });
  }

  return { AND: [base, { OR: branches }] };
}

/**
 * Builds a keyset pagination descriptor.
 *
 * `rows` must be fetched with `take: limit + 1` so we can tell "exactly limit
 * remaining" from "more to come" without a count query.
 *
 * There is deliberately no `tenantWhere` option. The tenant filter is injected
 * by the Prisma client extension on every query, so accepting a caller-supplied
 * copy of it here would only create a second, forgeable source of truth. The
 * `where` this returns is ANDed onto whatever filter the repository supplied.
 */
export function buildKeyset<T extends Sortable>(options: {
  limit: number;
  orderBy: SortField[];
  cursor?: string | undefined;
  rows: T[];
  sortValuesOf: (row: T) => string[];
}): KeysetPagination {
  const { limit, orderBy, cursor, rows, sortValuesOf } = options;

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  return {
    limit,
    orderBy,
    where: cursor === undefined ? null : (base) => keysetWhere(base, orderBy, cursor),
    lastSortValues: () => {
      const last = page.at(-1);
      return last ? sortValuesOf(last) : [];
    },
  };
}

/** Assembles the envelope from a page that was fetched with `limit + 1`. */
export function toEnvelope<T extends Sortable>(options: {
  rows: T[];
  limit: number;
  orderBy: SortField[];
  sortValuesOf: (row: T) => string[];
  total?: number | undefined;
}): Paginated<T> {
  const { rows, limit, orderBy, sortValuesOf, total } = options;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  const last = page.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeCursor({
          values: sortValuesOf(last),
          order: orderBy.map((f) => f.direction),
        })
      : null;

  return paginated(page, {
    nextCursor,
    hasMore,
    limit,
    ...(total === undefined ? {} : { total }),
  });
}

/* ----------------------------------------------------------- validation */

/**
 * Guard against a caller spraying repeated values into an `IN` filter, which
 * would otherwise produce an unbounded query plan.
 */
export function assertFilterValueCount(values: readonly unknown[], paramName: string): void {
  if (values.length > PAGINATION.MAX_FILTER_VALUES) {
    throw new ValidationError(`Too many values supplied for '${paramName}'.`, {
      details: {
        [paramName]: `at most ${PAGINATION.MAX_FILTER_VALUES} values are allowed`,
      },
    });
  }
}

/** Normalises a limit query param, clamping to the configured maximum. */
export function resolveLimit(requested: number | undefined): number {
  if (requested === undefined) return PAGINATION.DEFAULT_PAGE_SIZE;
  return Math.min(Math.max(1, Math.trunc(requested)), PAGINATION.MAX_PAGE_SIZE);
}