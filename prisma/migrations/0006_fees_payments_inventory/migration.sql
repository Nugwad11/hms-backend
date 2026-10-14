-- ═══════════════════════════════════════════════════════════════════════════
--  0006 — fees, online payment gateways, and the unified inventory subsystem
--
--  HAND-WRITTEN and IDEMPOTENT, following 0005's pattern. `prisma migrate
--  deploy` never re-runs an applied migration, so the already-live database
--  needs this incremental file even though a regenerated 0001 also carries the
--  tables, enums and foreign keys for fresh databases. Every statement is
--  guarded, so applying this to a database that already has the shape (a fresh
--  replay: 0001 → 0003 → this) is a no-op, not an error.
--
--  Contents
--    1. enums            — PaymentProvider, PaymentTransactionStatus
--    2. tables           — fee_items, payment_transactions and the five
--                          inventory tables
--    3. fee_items.category CHECK — the one vocabulary these tables add
--    4. indexes, unique constraints and foreign keys
--    5. row-level security, mirroring 0003's policy for all seven tables
--
--  The CHECK is written here as well as in the regenerated 0002 because on the
--  live database 0002 ran before fee_items existed. `ck_fee_items_category` is
--  guarded, so on a fresh replay (where 0002 already added it) it is a no-op.
--
--  The gateway secrets live in the environment, never in a table: a facility's
--  `settings` JSON holds only which provider is active and in which mode.
-- ═══════════════════════════════════════════════════════════════════════════


-- ── 1. enums ────────────────────────────────────────────────────────────────
--
-- `CREATE TYPE` has no `IF NOT EXISTS`, so each is created inside a guard that
-- checks `pg_type`. On a fresh replay 0001 created them already.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PaymentProvider') THEN
    CREATE TYPE "PaymentProvider" AS ENUM ('Paystack', 'Moniepoint');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PaymentTransactionStatus') THEN
    CREATE TYPE "PaymentTransactionStatus" AS ENUM
      ('Initiated', 'Pending', 'Succeeded', 'Failed', 'Abandoned');
  END IF;
END $$;


-- ── 2. tables ───────────────────────────────────────────────────────────────

-- Fee catalogue — the billable price list billing and the fees page draw from.
CREATE TABLE IF NOT EXISTS "fee_items" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "groupName" TEXT,
    "unitPrice" DECIMAL(18,2) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fee_items_pkey" PRIMARY KEY ("id")
);

-- One attempt to collect an invoice through an online provider.
CREATE TABLE IF NOT EXISTS "payment_transactions" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "invoiceId" UUID,
    "patientId" UUID,
    "provider" "PaymentProvider" NOT NULL,
    "providerReference" TEXT NOT NULL,
    "providerTransactionId" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "status" "PaymentTransactionStatus" NOT NULL DEFAULT 'Initiated',
    "authorizationUrl" TEXT,
    "accessCode" TEXT,
    "channel" TEXT,
    "gatewayResponse" TEXT,
    "failureReason" TEXT,
    "paymentId" UUID,
    "initiatedById" UUID,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "paidAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- The unified inventory subsystem. Separate from pharmacy's drug batches.
CREATE TABLE IF NOT EXISTS "inventory_items" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "unit" TEXT NOT NULL DEFAULT 'Unit',
    "unitCost" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "reorderLevel" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "inventory_stores" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_stores_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "inventory_suppliers" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_suppliers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "inventory_stock_moves" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "balanceAfter" INTEGER,
    "referenceType" TEXT,
    "referenceId" UUID,
    "performedById" UUID,
    "notes" TEXT,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_stock_moves_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "inventory_stock_levels" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_stock_levels_pkey" PRIMARY KEY ("id")
);


-- ── 3. the fee category vocabulary ──────────────────────────────────────────
--
-- `billing_category` (Patients' Billing) is the same seven values as
-- `bill_lines.category`, so `fee_items.category` reuses it. Guarded because a
-- fresh replay already added it via the regenerated 0002.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_fee_items_category') THEN
    ALTER TABLE "fee_items" ADD CONSTRAINT "ck_fee_items_category"
      CHECK ("category" IN ('Lab', 'Procedure', 'Radiology', 'Drug', 'Consumable', 'Nursing', 'Misc'));
  END IF;
END $$;


-- ── 4. indexes and constraints ──────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS "fee_items_facilityId_active_category_idx"
  ON "fee_items"("facilityId", "active", "category");
CREATE UNIQUE INDEX IF NOT EXISTS "fee_items_facilityId_code_key"
  ON "fee_items"("facilityId", "code");

CREATE INDEX IF NOT EXISTS "payment_transactions_facilityId_invoiceId_idx"
  ON "payment_transactions"("facilityId", "invoiceId");
CREATE INDEX IF NOT EXISTS "payment_transactions_facilityId_status_createdAt_idx"
  ON "payment_transactions"("facilityId", "status", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "payment_transactions_facilityId_providerReference_key"
  ON "payment_transactions"("facilityId", "providerReference");

CREATE INDEX IF NOT EXISTS "inventory_items_facilityId_active_category_idx"
  ON "inventory_items"("facilityId", "active", "category");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_items_facilityId_code_key"
  ON "inventory_items"("facilityId", "code");

CREATE INDEX IF NOT EXISTS "inventory_stores_facilityId_active_idx"
  ON "inventory_stores"("facilityId", "active");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_stores_facilityId_code_key"
  ON "inventory_stores"("facilityId", "code");

CREATE INDEX IF NOT EXISTS "inventory_suppliers_facilityId_active_idx"
  ON "inventory_suppliers"("facilityId", "active");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_suppliers_facilityId_code_key"
  ON "inventory_suppliers"("facilityId", "code");

CREATE INDEX IF NOT EXISTS "inventory_stock_moves_facilityId_itemId_occurredAt_idx"
  ON "inventory_stock_moves"("facilityId", "itemId", "occurredAt");
CREATE INDEX IF NOT EXISTS "inventory_stock_moves_facilityId_storeId_occurredAt_idx"
  ON "inventory_stock_moves"("facilityId", "storeId", "occurredAt");

CREATE INDEX IF NOT EXISTS "inventory_stock_levels_facilityId_storeId_idx"
  ON "inventory_stock_levels"("facilityId", "storeId");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_stock_levels_facilityId_itemId_storeId_key"
  ON "inventory_stock_levels"("facilityId", "itemId", "storeId");

-- Foreign keys: PostgreSQL has no `ADD CONSTRAINT IF NOT EXISTS`, and a fresh
-- replay already created them in 0001, so each is added behind a guard.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fee_items_facilityId_fkey') THEN
    ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_transactions_facilityId_fkey') THEN
    ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_transactions_paymentId_fkey') THEN
    ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_paymentId_fkey"
      FOREIGN KEY ("paymentId") REFERENCES "payments"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_facilityId_fkey') THEN
    ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stores_facilityId_fkey') THEN
    ALTER TABLE "inventory_stores" ADD CONSTRAINT "inventory_stores_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_suppliers_facilityId_fkey') THEN
    ALTER TABLE "inventory_suppliers" ADD CONSTRAINT "inventory_suppliers_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stock_moves_facilityId_fkey') THEN
    ALTER TABLE "inventory_stock_moves" ADD CONSTRAINT "inventory_stock_moves_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stock_moves_itemId_fkey') THEN
    ALTER TABLE "inventory_stock_moves" ADD CONSTRAINT "inventory_stock_moves_itemId_fkey"
      FOREIGN KEY ("itemId") REFERENCES "inventory_items"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stock_moves_storeId_fkey') THEN
    ALTER TABLE "inventory_stock_moves" ADD CONSTRAINT "inventory_stock_moves_storeId_fkey"
      FOREIGN KEY ("storeId") REFERENCES "inventory_stores"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stock_levels_facilityId_fkey') THEN
    ALTER TABLE "inventory_stock_levels" ADD CONSTRAINT "inventory_stock_levels_facilityId_fkey"
      FOREIGN KEY ("facilityId") REFERENCES "facilities"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stock_levels_itemId_fkey') THEN
    ALTER TABLE "inventory_stock_levels" ADD CONSTRAINT "inventory_stock_levels_itemId_fkey"
      FOREIGN KEY ("itemId") REFERENCES "inventory_items"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_stock_levels_storeId_fkey') THEN
    ALTER TABLE "inventory_stock_levels" ADD CONSTRAINT "inventory_stock_levels_storeId_fkey"
      FOREIGN KEY ("storeId") REFERENCES "inventory_stores"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;


-- ── 5. row-level security ───────────────────────────────────────────────────
--
-- 0003's loop scopes a table by the presence of a `facilityId` column. On a
-- fresh database these seven tables are created by the regenerated 0001 and
-- 0003 already writes their policy. On the live database 0001 already ran and
-- this file must install the same policy itself. DROP-then-CREATE makes both
-- paths converge on one policy without a "policy already exists" error, and
-- `app` exists by the time this file runs (0003 precedes it).

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'fee_items',
    'payment_transactions',
    'inventory_items',
    'inventory_stores',
    'inventory_suppliers',
    'inventory_stock_moves',
    'inventory_stock_levels'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', target || '_tenant_isolation', target);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING ("facilityId" = app.current_facility()) '
      'WITH CHECK ("facilityId" = app.current_facility())',
      target || '_tenant_isolation', target
    );
  END LOOP;
END $$;
