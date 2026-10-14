/**
 * Fees — wire schemas.
 *
 * A facility's billable price list (§1.2's fees surface). The catalogue is a
 * single model, `FeeItem`, so this module is a plain CRUD resource and the shapes
 * here are the whole contract:
 *
 *   GET    /api/v1/fees        — the price list, `?category=`, `?active=`, `?search=`
 *   POST   /api/v1/fees        — add an item
 *   PATCH  /api/v1/fees/:id    — edit one
 *   DELETE /api/v1/fees/:id    — remove one
 *
 * Two rules carry over from the admin module:
 *
 *   1. **Bodies are `.strict()`.** A bookkeeper typing `unitprice` instead of
 *      `unitPrice` gets a 422 naming the field, not a silent zero.
 *   2. **Queries are `.strip()`.** A stale link sending an unknown filter key is
 *      tolerated.
 *
 * `category` is constrained to the seven `BILLING_CATEGORIES`, because the
 * write-path copies a fee item's category straight onto the `BillLine` it
 * raises — a typo here would produce a charge the billing tabs cannot file.
 */
import { z } from "zod";

import { BILLING_CATEGORIES, type BillingCategory } from "../../config/constants.js";

/** The charge category a fee item belongs to — the seven `BILLING_CATEGORIES`. */
export const feeCategorySchema = z.enum(BILLING_CATEGORIES);

export type FeeCategory = BillingCategory;

/* --------------------------------------------------------------- bodies */

const codeField = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be letters, digits, hyphen or underscore");

const feeItemFields = {
  code: codeField,
  name: z.string().trim().min(1).max(160),
  category: feeCategorySchema,
  groupName: z.string().trim().max(80).nullable().optional(),
  /** `Decimal(18,2)`, but a price of a billion is already a data-entry mistake. */
  unitPrice: z.coerce.number().min(0).max(1_000_000_000),
  active: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).max(100_000).optional(),
};

/** `POST /fees` — every field but the three optional ones is required. */
export const createFeeItemSchema = z.object(feeItemFields).strict();

export type CreateFeeItemInput = z.infer<typeof createFeeItemSchema>;

/** `PATCH /fees/:id` — at least one field, each optional. */
export const updateFeeItemSchema = z
  .object(feeItemFields)
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "supply at least one field to update",
  });

export type UpdateFeeItemInput = z.infer<typeof updateFeeItemSchema>;

/* --------------------------------------------------------------- queries */

/**
 * `GET /fees` — optional `?category=`, `?active=` and `?search=`.
 *
 * `active` arrives as the string `"true"` / `"false"`, so it is parsed as those
 * two literals rather than through `z.coerce.boolean()`: `Boolean("false")` is
 * `true`, which would return the inactive rows a caller asked to exclude. The
 * preprocess makes the schema idempotent, which `validate` requires — the
 * middleware swaps its parsed output into `req.query` before the handler
 * re-parses.
 */
export const listFeeItemsQuerySchema = z
  .object({
    category: feeCategorySchema.optional(),
    active: z
      .preprocess(
        (value) => (value === "true" ? true : value === "false" ? false : value),
        z.boolean(),
      )
      .optional(),
    search: z.string().trim().min(1).max(120).optional(),
  })
  .strip();

export type ListFeeItemsQuery = z.infer<typeof listFeeItemsQuerySchema>;

/* ------------------------------------------------------------- path params */

export const feeItemIdParam = z.object({ id: z.uuid() }).strict();

/* --------------------------------------------------------- response shape */

/** A fee item on the wire. `unitPrice` is a display number. */
export interface FeeItemWire {
  id: string;
  code: string;
  name: string;
  category: FeeCategory;
  groupName: string | null;
  unitPrice: number;
  active: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}
