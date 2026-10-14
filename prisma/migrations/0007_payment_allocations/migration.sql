-- Payment receipts may be allocated across multiple invoices. Existing
-- single-invoice payments are backfilled so historical settlement remains
-- represented in the allocation ledger.

ALTER TABLE "payments" ALTER COLUMN "invoiceId" DROP NOT NULL;

CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

INSERT INTO "payment_allocations" ("id", "facilityId", "paymentId", "invoiceId", "amount")
SELECT gen_random_uuid(), "facilityId", "id", "invoiceId", "amount"
FROM "payments"
WHERE "invoiceId" IS NOT NULL;

CREATE UNIQUE INDEX "payment_allocations_facilityId_paymentId_invoiceId_key"
  ON "payment_allocations"("facilityId", "paymentId", "invoiceId");
CREATE INDEX "payment_allocations_facilityId_invoiceId_createdAt_idx"
  ON "payment_allocations"("facilityId", "invoiceId", "createdAt");
CREATE INDEX "payment_allocations_facilityId_paymentId_idx"
  ON "payment_allocations"("facilityId", "paymentId");

CREATE UNIQUE INDEX "bill_lines_one_live_source_charge_key"
  ON "bill_lines"("facilityId", "sourceType", "sourceId")
  WHERE "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL;

ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "payment_allocations_facilityId_fkey"
  FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "payment_allocations_paymentId_fkey"
  FOREIGN KEY ("paymentId") REFERENCES "payments"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "payment_allocations_invoiceId_fkey"
  FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payment_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_allocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_allocations_tenant_isolation"
  ON "payment_allocations"
  USING ("facilityId" = app.current_facility())
  WITH CHECK ("facilityId" = app.current_facility());
