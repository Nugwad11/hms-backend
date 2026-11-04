/**
 * Billing router — three prefixes, one permission.
 *
 * §1.2's billing reads and task 10.12 writes ship as per-path router factories
 * so `router.ts` mounts each prefix explicitly (the same shape as nursing and
 * inpatient):
 *
 *   GET /api/v1/billing   — the charge queues, `?patient=`, `?tab=`
 *   GET /api/v1/invoices  — the invoice ledger, `?patient=`, `?billingProfile=`
 *   GET /api/v1/claims    — the insurance claim ledger, `?patient=`
 *
 * The group mount applies `authenticate` + `requireTenant`; each route then
 * demands `billing:read`.
 *
 * The mount table's comment named all three mounts `billingRouter` as shorthand;
 * the factories are distinct per path so each prefix is mounted explicitly, as
 * the other multi-path modules do.
 *
 * Multi-table writes are handled by `write-service.ts`, which owns the workflow
 * transaction and its audit record.
 */
import { Router, type Request } from "express";

import { PERMISSIONS } from "../../config/constants.js";
import { normaliseIp } from "../../http/middleware/audit.js";
import { requireJsonBody } from "../../http/middleware/not-found.js";
import { requirePermission } from "../../http/middleware/require-permission.js";
import { currentContext } from "../../http/middleware/request-context.js";
import { validate } from "../../http/middleware/validate.js";
import { created, ok } from "../../http/response.js";
import { getInvoice, listBillLines, listClaims, listInvoices } from "./service.js";
import * as writeService from "./write-service.js";
import { billingQuerySchema, claimsQuerySchema, invoicesQuerySchema } from "./schemas.js";
import {
  chargeSchema,
  claimIdParam,
  claimPaymentSchema,
  createClaimSchema,
  createInvoiceSchema,
  createWriteOffSchema,
  rejectWriteOffSchema,
  writeOffIdParam,
} from "./write-schemas.js";

function facts(req: Request): Parameters<typeof writeService.createCharge>[1] {
  return {
    requestId: currentContext()?.requestId ?? "n/a",
    ipAddress: req.ip === undefined ? null : normaliseIp(req.ip),
    userAgent: req.get("user-agent") ?? null,
  };
}

/** `GET /api/v1/billing` — optional `?patient=`, optional `?tab=`. */
export function billingRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: billingQuerySchema }),
    async (req, res) => {
      ok(res, await listBillLines(billingQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/charge",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: chargeSchema }),
    async (req, res) => {
      const line = await writeService.createCharge(chargeSchema.parse(req.body), facts(req));
      created(res, line, `${req.baseUrl}/charges/${line.id}`);
    },
  );
  return router;
}

/** `GET /api/v1/invoices` — optional `?patient=`, optional `?billingProfile=`. */
export function invoicesRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: invoicesQuerySchema }),
    async (req, res) => {
      ok(res, await listInvoices(invoicesQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: createInvoiceSchema }),
    async (req, res) => {
      const invoice = await writeService.createInvoice(
        createInvoiceSchema.parse(req.body),
        facts(req),
      );
      created(res, invoice, `${req.baseUrl}/${encodeURIComponent(invoice.id)}`);
    },
  );
  router.get(
    "/:id",
    requirePermission(PERMISSIONS.BILLING_READ),
    async (req, res) => {
      const id = Array.isArray(req.params.id) ? req.params.id[0]! : (req.params.id ?? "");
      ok(res, await getInvoice(id));
    },
  );
  return router;
}

/** `GET /api/v1/claims` — optional `?patient=`. */
export function claimsRouter(): Router {
  const router = Router();
  router.get(
    "/",
    requirePermission(PERMISSIONS.BILLING_READ),
    validate({ query: claimsQuerySchema }),
    async (req, res) => {
      ok(res, await listClaims(claimsQuerySchema.parse(req.query)));
    },
  );
  router.post(
    "/",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    requireJsonBody,
    validate({ body: createClaimSchema }),
    async (req, res) => {
      const claim = await writeService.createClaim(createClaimSchema.parse(req.body), facts(req));
      created(res, claim, `${req.baseUrl}/${encodeURIComponent(claim.id)}`);
    },
  );
  router.post(
    "/:id/submit",
    requirePermission(PERMISSIONS.BILLING_WRITE),
    validate({ params: claimIdParam }),
    async (req, res) => {
      const { id } = claimIdParam.parse(req.params);
      ok(res, await writeService.submitClaim(id, facts(req)));
    },
  );
  router.post(
    "/:id/pay",
    requirePermission(PERMISSIONS.BILLING_APPROVE_CLAIM),
    requireJsonBody,
    validate({ params: claimIdParam, body: claimPaymentSchema }),
    async (req, res) => {
      const { id } = claimIdParam.parse(req.params);
      const body = claimPaymentSchema.parse(req.body);
      ok(res, await writeService.payClaim(id, body.reference === undefined ? {} : { reference: body.reference }, facts(req)));
    },
  );
  return router;
}

/** Write-off requests and second-person approval. */
export function writeOffsRouter(): Router {
  const router = Router();
  router.post(
    "/",
    requirePermission(PERMISSIONS.BILLING_WRITE_OFF),
    requireJsonBody,
    validate({ body: createWriteOffSchema }),
    async (req, res) => {
      const writeOff = await writeService.createWriteOff(
        createWriteOffSchema.parse(req.body),
        facts(req),
      );
      created(res, writeOff, `${req.baseUrl}/${writeOff.id}`);
    },
  );
  router.post(
    "/:id/approve",
    requirePermission(PERMISSIONS.BILLING_WRITE_OFF),
    validate({ params: writeOffIdParam }),
    async (req, res) => {
      const { id } = writeOffIdParam.parse(req.params);
      ok(res, await writeService.approveWriteOff(id, facts(req)));
    },
  );
  router.post(
    "/:id/reject",
    requirePermission(PERMISSIONS.BILLING_WRITE_OFF),
    requireJsonBody,
    validate({ params: writeOffIdParam, body: rejectWriteOffSchema }),
    async (req, res) => {
      const { id } = writeOffIdParam.parse(req.params);
      const body = rejectWriteOffSchema.parse(req.body);
      ok(res, await writeService.rejectWriteOff(id, body.reason, facts(req)));
    },
  );
  return router;
}
