-- GENERATED FILE — do not edit by hand.
-- Source: prisma/schema.prisma
-- Regenerate: npm run db:generate

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "citext";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('Pending', 'Active', 'Suspended', 'Disabled');

-- CreateEnum
CREATE TYPE "TokenPurpose" AS ENUM ('PasswordReset', 'EmailVerification', 'StaffInvitation', 'MfaEnrollment', 'EmailChange');

-- CreateEnum
CREATE TYPE "PaymentProvider" AS ENUM ('Paystack', 'Moniepoint');

-- CreateEnum
CREATE TYPE "PaymentTransactionStatus" AS ENUM ('Initiated', 'Pending', 'Succeeded', 'Failed', 'Abandoned');

-- CreateEnum
CREATE TYPE "JobName" AS ENUM ('LaboratoryTatBreachSweep', 'NursingOverdueTaskSweep', 'NursingVitalsEscalation', 'InpatientDailyBedCharge', 'InpatientExpiredBedAlert', 'BillingUnbilledSweep', 'BillingAgedUnbilledAlert', 'PharmacyExpiryAlert', 'PharmacyLowStockAlert', 'ReferralsStaleResponseAlert', 'ReportingNightlySummary', 'PlatformAuditChainVerify', 'PlatformIdSequenceIntegrity', 'PlatformOutboxDispatch', 'PlatformSessionSweep');

-- CreateTable
CREATE TABLE "facilities" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "country" TEXT NOT NULL DEFAULT 'NG',
    "phone" TEXT,
    "email" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Lagos',
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "insurerCode" TEXT,
    "logoUrl" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "facilities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "phone" TEXT,
    "status" "UserStatus" NOT NULL DEFAULT 'Pending',
    "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
    "mfaSecretEnc" TEXT,
    "emailVerifiedAt" TIMESTAMPTZ(6),
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "passwordChangedAt" TIMESTAMPTZ(6),
    "passwordHistory" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMPTZ(6),
    "lastLoginAt" TIMESTAMPTZ(6),
    "passwordExpiresAt" TIMESTAMPTZ(6),
    "title" TEXT,
    "speciality" TEXT,
    "licenseNumber" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "deletedAt" TIMESTAMPTZ(6),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_facilities" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "staffNumber" TEXT,
    "departmentId" UUID,
    "categoryId" UUID,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_facilities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_categories" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "facilityId" UUID,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "description" TEXT,
    "isPrivileged" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "roleId" UUID NOT NULL,
    "permissionId" UUID NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "userId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("userId","roleId")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "rotatedFromId" UUID,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "lastUsedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    "absoluteExpiresAt" TIMESTAMPTZ(6) NOT NULL,
    "revokedAt" TIMESTAMPTZ(6),
    "revokedReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_tokens" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "purpose" "TokenPurpose" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    "consumedAt" TIMESTAMPTZ(6),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "id_counters" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "series" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "current" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "id_counters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "sequence" BIGINT NOT NULL,
    "actorId" UUID,
    "actorEmail" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "businessId" TEXT,
    "requestId" TEXT,
    "method" TEXT,
    "path" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "before" JSONB,
    "after" JSONB,
    "diff" JSONB,
    "emergencyOverride" BOOLEAN NOT NULL DEFAULT false,
    "overrideReason" TEXT,
    "hash" TEXT NOT NULL,
    "prevHash" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "actorId" UUID,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "availableAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(6),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "userId" UUID,
    "key" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "lockedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(6),
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "href" TEXT,
    "eventId" TEXT,
    "readAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patients" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "emrId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "middleName" TEXT,
    "dateOfBirth" DATE NOT NULL,
    "sex" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "phoneHash" TEXT,
    "emailHash" TEXT,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "country" TEXT NOT NULL DEFAULT 'NG',
    "bloodGroup" TEXT,
    "billingProfile" TEXT NOT NULL DEFAULT 'Private',
    "insurerName" TEXT,
    "insurerCode" TEXT,
    "policyNumber" TEXT,
    "policyExpiryDate" DATE,
    "outstandingBalance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "creditLimit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "totalCharged" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "totalPaid" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "registeredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastVisitAt" TIMESTAMPTZ(6),
    "identityVerified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedAt" TIMESTAMPTZ(6),
    "deceasedAt" TIMESTAMPTZ(6),
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "deletedAt" TIMESTAMPTZ(6),

    CONSTRAINT "patients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "allergens" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "allergen" TEXT NOT NULL,
    "reaction" TEXT,
    "severity" TEXT NOT NULL DEFAULT 'Mild',
    "effectiveFrom" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMPTZ(6),
    "enteredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enteredById" UUID,
    "retiredAt" TIMESTAMPTZ(6),
    "retiredById" UUID,
    "retireReason" TEXT,

    CONSTRAINT "allergens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medical_history_entries" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "condition" TEXT NOT NULL,
    "since" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "notes" TEXT,
    "effectiveFrom" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMPTZ(6),
    "recordedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enteredById" UUID,
    "retiredAt" TIMESTAMPTZ(6),
    "retireReason" TEXT,

    CONSTRAINT "medical_history_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_policies" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "insurerName" TEXT NOT NULL,
    "insurerCode" TEXT,
    "policyNumber" TEXT NOT NULL,
    "paCode" TEXT,
    "coverageLimit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "copayPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "effectiveFrom" TIMESTAMPTZ(6) NOT NULL,
    "effectiveTo" TIMESTAMPTZ(6),
    "retiredAt" TIMESTAMPTZ(6),
    "retireReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "insurance_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient_consents" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "consentType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "signatureAttachmentId" UUID,
    "witnessName" TEXT,
    "witnessStaffId" UUID,
    "grantedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(6),
    "revokedAt" TIMESTAMPTZ(6),
    "revokeReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinics" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "defaultDurationMinutes" INTEGER NOT NULL DEFAULT 15,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "clinics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resources" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "resources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointments" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "clinicianId" UUID,
    "roomResourceId" UUID,
    "department" TEXT,
    "appointmentType" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'Unconfirmed',
    "startsAt" TIMESTAMPTZ(6) NOT NULL,
    "endsAt" TIMESTAMPTZ(6) NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 15,
    "walkIn" BOOLEAN NOT NULL DEFAULT false,
    "referredBy" TEXT,
    "referralCompanyId" UUID,
    "checkedIn" BOOLEAN NOT NULL DEFAULT false,
    "checkedInAt" TIMESTAMPTZ(6),
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelReason" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resource_bookings" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "resourceId" UUID NOT NULL,
    "appointmentId" UUID,
    "procedureId" UUID,
    "imagingRequestId" UUID,
    "startsAt" TIMESTAMPTZ(6) NOT NULL,
    "endsAt" TIMESTAMPTZ(6) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "resource_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "encounters" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "encounterId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "clinicianId" UUID,
    "appointmentId" UUID,
    "encounterType" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'Scheduled',
    "scheduledAt" TIMESTAMPTZ(6) NOT NULL,
    "startedAt" TIMESTAMPTZ(6),
    "concludedAt" TIMESTAMPTZ(6),
    "currentStep" INTEGER NOT NULL DEFAULT 1,
    "signedOff" BOOLEAN NOT NULL DEFAULT false,
    "signedOffAt" TIMESTAMPTZ(6),
    "signedOffById" UUID,
    "primaryDiagnosis" TEXT,
    "diagnosisCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "referredTo" TEXT,
    "referredSpecialisation" TEXT,
    "referringFacilityName" TEXT,
    "disposition" TEXT,
    "summary" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "allergiesChecked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "encounters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "encounter_steps" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "encounterId" UUID NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "stepKey" TEXT NOT NULL,
    "content" JSONB NOT NULL DEFAULT '{}',
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMPTZ(6),
    "completedById" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "encounter_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diagnoses" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "encounterId" UUID,
    "patientId" UUID NOT NULL,
    "code" TEXT,
    "description" TEXT NOT NULL,
    "rank" INTEGER NOT NULL DEFAULT 1,
    "clinicalStatus" TEXT NOT NULL DEFAULT 'Active',
    "effectiveFrom" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMPTZ(6),
    "enteredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enteredById" UUID,

    CONSTRAINT "diagnoses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wards" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "clinicId" UUID,
    "consultantId" UUID,
    "dailyCharge" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "wards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "beds" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "wardId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Available',
    "reservedForPatientId" UUID,
    "reservedUntil" TIMESTAMPTZ(6),
    "dailyCharge" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "beds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admissions" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "admissionId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "wardId" UUID,
    "bedId" UUID,
    "consultantId" UUID,
    "referringDoctorName" TEXT,
    "admittingDoctorId" UUID,
    "diagnosis" TEXT,
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "admittedAt" TIMESTAMPTZ(6),
    "bedChargeStartsAt" TIMESTAMPTZ(6),
    "expectedDischargeAt" TIMESTAMPTZ(6),
    "dischargeType" TEXT,
    "dischargedAt" TIMESTAMPTZ(6),
    "dischargeFormCompletedAt" TIMESTAMPTZ(6),
    "dischargeSummary" TEXT,
    "dischargedToFacilityName" TEXT,
    "accruedBedCharges" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "lastBedChargeAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "admissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_bed_charges" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "chargeDate" DATE NOT NULL,
    "rate" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "policy" TEXT NOT NULL DEFAULT 'full_day',
    "billLineId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_bed_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vital_readings" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "admissionId" UUID,
    "recordedAt" TIMESTAMPTZ(6) NOT NULL,
    "recordedById" UUID,
    "recordedByName" TEXT,
    "respiratoryRate" INTEGER NOT NULL,
    "oxygenSaturation" INTEGER NOT NULL,
    "temperature" DOUBLE PRECISION NOT NULL,
    "systolic" INTEGER NOT NULL,
    "diastolic" INTEGER NOT NULL,
    "pulse" INTEGER NOT NULL,
    "avpu" TEXT NOT NULL DEFAULT 'A',
    "painScore" INTEGER,
    "bloodGlucose" INTEGER,
    "criticalFlag" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "amendedFromId" UUID,
    "voidedAt" TIMESTAMPTZ(6),
    "voidReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vital_readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinical_tasks" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "admissionId" UUID,
    "category" TEXT NOT NULL,
    "taskCount" INTEGER NOT NULL,
    "interval" TEXT NOT NULL,
    "intervalMinutes" INTEGER NOT NULL,
    "startsAt" TIMESTAMPTZ(6) NOT NULL,
    "completedCount" INTEGER NOT NULL DEFAULT 0,
    "lastReading" TEXT,
    "lastCompletedAt" TIMESTAMPTZ(6),
    "status" TEXT NOT NULL DEFAULT 'Due',
    "dueTimes" TIMESTAMP(3)[] DEFAULT ARRAY[]::TIMESTAMP(3)[],
    "assignedToId" UUID,
    "completedById" UUID,
    "completedAt" TIMESTAMPTZ(6),
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "clinical_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mar_entries" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "admissionId" UUID,
    "prescriptionId" UUID,
    "prescriptionLineId" UUID,
    "drug" TEXT NOT NULL,
    "strength" TEXT,
    "frequency" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "dueAt" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Due',
    "doseGiven" TEXT,
    "administeredAt" TIMESTAMPTZ(6),
    "administeredById" UUID,
    "notAdministeredReason" TEXT,
    "comment" TEXT,
    "prn" BOOLEAN NOT NULL DEFAULT false,
    "timesGiven" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "mar_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fluid_entries" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "admissionId" UUID,
    "direction" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "volumeMl" INTEGER NOT NULL,
    "recordedAt" TIMESTAMPTZ(6) NOT NULL,
    "recordedById" UUID,
    "recordedByName" TEXT,
    "fluidType" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fluid_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "special_events" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID,
    "admissionId" UUID,
    "wardId" UUID,
    "title" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" UUID,
    "recordedByName" TEXT NOT NULL,
    "actionTaken" TEXT,
    "resolvedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "special_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_tests" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "panelId" UUID,
    "department" TEXT,
    "specimen" TEXT,
    "method" TEXT,
    "price" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "tatRoutineMinutes" INTEGER,
    "tatUrgentMinutes" INTEGER,
    "tatStatMinutes" INTEGER,
    "criticalLow" DOUBLE PRECISION,
    "criticalHigh" DOUBLE PRECISION,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "lab_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_panels" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "lab_panels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_requests" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "labRequestId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "encounterId" UUID,
    "orderedById" UUID,
    "testId" UUID,
    "panelId" UUID,
    "testName" TEXT NOT NULL,
    "panelName" TEXT,
    "businessUnit" TEXT NOT NULL,
    "orderedVia" TEXT NOT NULL,
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" TEXT NOT NULL DEFAULT 'Open Request',
    "priority" TEXT NOT NULL DEFAULT 'Routine',
    "clinicalNotes" TEXT,
    "specimenTakenAt" TIMESTAMPTZ(6),
    "specimenTakenById" UUID,
    "specimenReceivedAt" TIMESTAMPTZ(6),
    "resultFilledAt" TIMESTAMPTZ(6),
    "resultFilledById" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    "approvedById" UUID,
    "rejectedAt" TIMESTAMPTZ(6),
    "rejectedReason" TEXT,
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelReason" TEXT,
    "hasCriticalResult" BOOLEAN NOT NULL DEFAULT false,
    "billLineId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "lab_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_panel_requests" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "panelRequestId" UUID NOT NULL,
    "panelId" UUID NOT NULL,
    "labRequestId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_panel_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_results" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "labRequestId" UUID NOT NULL,
    "testId" UUID,
    "test" TEXT NOT NULL,
    "valueNumeric" DOUBLE PRECISION,
    "valueText" TEXT,
    "unit" TEXT,
    "referenceRange" TEXT,
    "refLow" DOUBLE PRECISION,
    "refHigh" DOUBLE PRECISION,
    "flag" TEXT,
    "isCritical" BOOLEAN NOT NULL DEFAULT false,
    "criticalAcknowledgedAt" TIMESTAMPTZ(6),
    "criticalAcknowledgedById" UUID,
    "performedAt" TIMESTAMPTZ(6),
    "performedById" UUID,
    "notes" TEXT,
    "voidedAt" TIMESTAMPTZ(6),
    "voidReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "lab_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imaging_investigations" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "modality" TEXT,
    "bodyPart" TEXT,
    "price" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "resourceId" UUID,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "imaging_investigations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imaging_requests" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "imagingRequestId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "encounterId" UUID,
    "investigationId" UUID,
    "requestedById" UUID,
    "investigation" TEXT NOT NULL,
    "businessUnit" TEXT NOT NULL,
    "orderedVia" TEXT NOT NULL,
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" TEXT NOT NULL DEFAULT 'Open request',
    "clinicalNotes" TEXT,
    "bookedResourceId" UUID,
    "scheduledAt" TIMESTAMPTZ(6),
    "capturedAt" TIMESTAMPTZ(6),
    "reportedAt" TIMESTAMPTZ(6),
    "reportedById" UUID,
    "reportNotes" TEXT,
    "approvedAt" TIMESTAMPTZ(6),
    "approvedById" UUID,
    "rejectedAt" TIMESTAMPTZ(6),
    "rejectedReason" TEXT,
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelReason" TEXT,
    "billLineId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "imaging_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drugs" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "generic" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "strength" TEXT NOT NULL,
    "form" TEXT,
    "formulary" TEXT,
    "unit" TEXT NOT NULL DEFAULT 'Tablet',
    "packSize" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "requiresColdChain" BOOLEAN NOT NULL DEFAULT false,
    "controlled" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "drugs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drug_batches" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "drugId" UUID NOT NULL,
    "batchNo" TEXT NOT NULL,
    "expiryDate" DATE NOT NULL,
    "stock" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "unitPrice" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "supplier" TEXT,
    "receivedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "drug_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drug_stock_moves" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "drugId" UUID NOT NULL,
    "batchId" UUID,
    "reason" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "balanceAfter" INTEGER,
    "referenceType" TEXT,
    "referenceId" UUID,
    "performedById" UUID,
    "notes" TEXT,
    "occurredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drug_stock_moves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prescriptions" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "prescriptionId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "encounterId" UUID,
    "prescribedById" UUID,
    "businessUnit" TEXT NOT NULL,
    "formulary" TEXT,
    "writtenAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "writtenVia" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'Open',
    "origin" TEXT NOT NULL DEFAULT 'Internal',
    "allergyAlert" TEXT,
    "allergyAlertAcknowledgedAt" TIMESTAMPTZ(6),
    "substitutionFrom" TEXT,
    "substitutionTo" TEXT,
    "substitutionReason" TEXT,
    "substitutedAt" TIMESTAMPTZ(6),
    "dispensedAt" TIMESTAMPTZ(6),
    "dispensedById" UUID,
    "cost" DECIMAL(18,2),
    "outstandingBill" DECIMAL(18,2),
    "billLineId" UUID,
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelReason" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "prescriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prescription_lines" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "prescriptionId" UUID NOT NULL,
    "drugId" UUID,
    "generic" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "strength" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "dose" TEXT,
    "durationDays" INTEGER NOT NULL DEFAULT 1,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "refillable" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prescription_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procedure_types" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "price" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "checklistTemplate" JSONB NOT NULL DEFAULT '[]',
    "durationMinutes" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "procedure_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procedure_requests" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "procedureId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "encounterId" UUID,
    "procedureTypeId" UUID,
    "requestedById" UUID,
    "location" TEXT NOT NULL,
    "businessUnit" TEXT NOT NULL,
    "category" TEXT,
    "procedureName" TEXT NOT NULL,
    "primaryDiagnosis" TEXT,
    "requestNote" TEXT,
    "referredBy" TEXT,
    "status" TEXT NOT NULL DEFAULT 'Open',
    "billing" TEXT NOT NULL DEFAULT 'Bill Later',
    "orderedVia" TEXT NOT NULL,
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduledAt" TIMESTAMPTZ(6),
    "startedAt" TIMESTAMPTZ(6),
    "startedById" UUID,
    "concludedAt" TIMESTAMPTZ(6),
    "concludedById" UUID,
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelReason" TEXT,
    "billLineId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "procedure_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procedure_resources" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "procedureId" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "staffName" TEXT NOT NULL,
    "staffId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "procedure_resources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procedure_consumables" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "procedureId" UUID NOT NULL,
    "item" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit" TEXT,
    "consumableRequestId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "procedure_consumables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procedure_medications" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "procedureId" UUID NOT NULL,
    "drug" TEXT NOT NULL,
    "dose" TEXT,
    "route" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "procedure_medications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procedure_notes" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "procedureId" UUID NOT NULL,
    "noteType" TEXT NOT NULL,
    "specialty" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "authoredById" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "procedure_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "procedure_checklist_items" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "procedureId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedById" UUID,
    "verifiedAt" TIMESTAMPTZ(6),
    "isBlocking" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "procedure_checklist_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consumable_requests" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "consumableRequestId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "requestedById" UUID,
    "item" TEXT NOT NULL,
    "onCombo" BOOLEAN NOT NULL DEFAULT false,
    "businessUnit" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'Open',
    "quantity" INTEGER,
    "batch" TEXT,
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "filledAt" TIMESTAMPTZ(6),
    "completedAt" TIMESTAMPTZ(6),
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "consumable_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_lines" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "encounterId" UUID,
    "admissionId" UUID,
    "clinicId" UUID,
    "category" TEXT NOT NULL,
    "serviceCentre" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(18,2) NOT NULL,
    "discount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "amount" DECIMAL(18,2) NOT NULL,
    "orderedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "billed" BOOLEAN NOT NULL DEFAULT false,
    "billedAt" TIMESTAMPTZ(6),
    "invoiceId" UUID,
    "claimId" UUID,
    "sourceType" TEXT,
    "sourceId" UUID,
    "tab" TEXT NOT NULL DEFAULT 'Unbilled',
    "voidedAt" TIMESTAMPTZ(6),
    "voidReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bill_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "billingProfile" TEXT NOT NULL DEFAULT 'Private',
    "insurerName" TEXT,
    "policyNumber" TEXT,
    "paCode" TEXT,
    "subtotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "discount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "vat" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "amountPaid" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "issuedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMPTZ(6),
    "voidReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "receivedById" UUID,
    "receivedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMPTZ(6),
    "reverseReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claims" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "claimId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "invoiceId" UUID,
    "insurerName" TEXT NOT NULL,
    "insurerCode" TEXT,
    "policyNumber" TEXT,
    "paCode" TEXT,
    "amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "approvedAmount" DECIMAL(18,2),
    "state" TEXT NOT NULL DEFAULT 'Draft',
    "lineCount" INTEGER NOT NULL DEFAULT 0,
    "raisedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMPTZ(6),
    "paidAt" TIMESTAMPTZ(6),
    "rejectedAt" TIMESTAMPTZ(6),
    "rejectedReason" TEXT,
    "responseDueAt" TIMESTAMPTZ(6),
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "write_offs" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "invoiceId" UUID,
    "amount" DECIMAL(18,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "requestedById" UUID,
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    "rejectedAt" TIMESTAMPTZ(6),
    "rejectReason" TEXT,
    "emergencyOverride" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "write_offs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_items" (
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

-- CreateTable
CREATE TABLE "payment_transactions" (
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

-- CreateTable
CREATE TABLE "inventory_items" (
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

-- CreateTable
CREATE TABLE "inventory_stores" (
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

-- CreateTable
CREATE TABLE "inventory_suppliers" (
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

-- CreateTable
CREATE TABLE "inventory_stock_moves" (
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

-- CreateTable
CREATE TABLE "inventory_stock_levels" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_stock_levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "physiotherapy_sessions" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "physiotherapyId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "therapistId" UUID,
    "bookedAt" TIMESTAMPTZ(6) NOT NULL,
    "sessionsAvailable" INTEGER NOT NULL DEFAULT 0,
    "sessionsUsed" INTEGER NOT NULL DEFAULT 0,
    "sessionNotes" JSONB NOT NULL DEFAULT '[]',
    "dischargedAt" TIMESTAMPTZ(6),
    "outcome" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "physiotherapy_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "antenatal_enrollments" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "bookedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL,
    "complicationNote" TEXT,
    "obstetricianId" UUID,
    "obstetricianName" TEXT NOT NULL,
    "lmp" DATE,
    "lmpSource" TEXT NOT NULL DEFAULT 'Unknown',
    "edd" DATE NOT NULL,
    "fatherName" TEXT NOT NULL,
    "fatherPhone" TEXT NOT NULL,
    "fatherBloodGroup" TEXT,
    "gravida" INTEGER,
    "para" INTEGER,
    "miscarriages" INTEGER,
    "packagePlan" TEXT,
    "visits" JSONB NOT NULL DEFAULT '[]',
    "outcomeRecorded" BOOLEAN NOT NULL DEFAULT false,
    "outcome" TEXT,
    "outcomeAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "antenatal_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fetal_monitoring_records" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "fetalMonitoringId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "recordedById" UUID,
    "recordedByName" TEXT NOT NULL,
    "recordedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "method" TEXT NOT NULL,
    "lmp" DATE,
    "baselineBpm" INTEGER NOT NULL,
    "variabilityAmplitude" INTEGER NOT NULL,
    "accelerations" INTEGER NOT NULL DEFAULT 0,
    "sinusoidal" BOOLEAN NOT NULL DEFAULT false,
    "contractionFrequency" INTEGER,
    "interpretation" TEXT,
    "traceSamples" JSONB NOT NULL DEFAULT '[]',
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fetal_monitoring_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fetal_monitoring_decelerations" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "recordId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "depthBpm" INTEGER NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fetal_monitoring_decelerations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medical_reports" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "reportId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "clinicId" UUID,
    "requestedById" UUID,
    "businessCentre" TEXT NOT NULL,
    "medicalExam" TEXT NOT NULL,
    "requestNote" TEXT,
    "referredBy" TEXT,
    "referralCompanyId" UUID,
    "state" TEXT NOT NULL DEFAULT 'Open',
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMPTZ(6),
    "approvedById" UUID,
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelReason" TEXT,
    "releasedAt" TIMESTAMPTZ(6),
    "billLineId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "medical_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medical_report_notes" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "authoredById" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medical_report_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_companies" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "contactPerson" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "address" TEXT,
    "insurerCode" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "referral_companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "patientId" UUID,
    "referrerName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "reason" TEXT,
    "responseDueAt" TIMESTAMPTZ(6) NOT NULL,
    "respondedAt" TIMESTAMPTZ(6),
    "responseNotes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_referral_imports" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "companyId" UUID,
    "externalId" TEXT NOT NULL,
    "batchId" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT,
    "patientId" UUID,
    "prescriptionId" UUID,
    "error" TEXT,
    "receivedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "external_referral_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_import_batches" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'api',
    "totalRecords" INTEGER NOT NULL DEFAULT 0,
    "processedRecords" INTEGER NOT NULL DEFAULT 0,
    "failedRecords" INTEGER NOT NULL DEFAULT 0,
    "skippedRecords" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT,
    "error" TEXT,
    "requestedById" UUID,
    "requestedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(6),

    CONSTRAINT "referral_import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID,
    "uploadedById" UUID,
    "ownerType" TEXT NOT NULL,
    "ownerId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "driver" TEXT NOT NULL DEFAULT 'local',
    "bucket" TEXT,
    "key" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "scanStatus" TEXT NOT NULL DEFAULT 'pending',
    "scanDetail" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    "deletedAt" TIMESTAMPTZ(6),

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_AttachmentToImagingRequest" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_AttachmentToImagingRequest_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_AttachmentToProcedureRequest" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_AttachmentToProcedureRequest_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_AttachmentToMedicalReport" (
    "A" UUID NOT NULL,
    "B" UUID NOT NULL,

    CONSTRAINT "_AttachmentToMedicalReport_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "facilities_slug_key" ON "facilities"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "user_facilities_facilityId_active_idx" ON "user_facilities"("facilityId", "active");

-- CreateIndex
CREATE INDEX "user_facilities_departmentId_idx" ON "user_facilities"("departmentId");

-- CreateIndex
CREATE INDEX "user_facilities_categoryId_idx" ON "user_facilities"("categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "user_facilities_userId_facilityId_key" ON "user_facilities"("userId", "facilityId");

-- CreateIndex
CREATE INDEX "departments_facilityId_active_sortOrder_idx" ON "departments"("facilityId", "active", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "departments_facilityId_name_key" ON "departments"("facilityId", "name");

-- CreateIndex
CREATE INDEX "user_categories_facilityId_active_sortOrder_idx" ON "user_categories"("facilityId", "active", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "user_categories_facilityId_key_key" ON "user_categories"("facilityId", "key");

-- CreateIndex
CREATE INDEX "roles_facilityId_idx" ON "roles"("facilityId");

-- CreateIndex
CREATE UNIQUE INDEX "roles_facilityId_key_key" ON "roles"("facilityId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_key_key" ON "permissions"("key");

-- CreateIndex
CREATE INDEX "role_permissions_permissionId_idx" ON "role_permissions"("permissionId");

-- CreateIndex
CREATE INDEX "user_roles_roleId_idx" ON "user_roles"("roleId");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_refreshTokenHash_key" ON "sessions"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_revokedAt_idx" ON "sessions"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "sessions_facilityId_revokedAt_idx" ON "sessions"("facilityId", "revokedAt");

-- CreateIndex
CREATE INDEX "sessions_expiresAt_idx" ON "sessions"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "verification_tokens_tokenHash_key" ON "verification_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "verification_tokens_userId_purpose_idx" ON "verification_tokens"("userId", "purpose");

-- CreateIndex
CREATE INDEX "verification_tokens_expiresAt_idx" ON "verification_tokens"("expiresAt");

-- CreateIndex
CREATE INDEX "id_counters_facilityId_series_idx" ON "id_counters"("facilityId", "series");

-- CreateIndex
CREATE UNIQUE INDEX "id_counters_facilityId_series_period_periodKey_key" ON "id_counters"("facilityId", "series", "period", "periodKey");

-- CreateIndex
CREATE INDEX "audit_logs_facilityId_createdAt_idx" ON "audit_logs"("facilityId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_logs_facilityId_entityType_entityId_idx" ON "audit_logs"("facilityId", "entityType", "entityId");

-- CreateIndex
CREATE INDEX "audit_logs_actorId_createdAt_idx" ON "audit_logs"("actorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "audit_logs_facilityId_sequence_key" ON "audit_logs"("facilityId", "sequence");

-- CreateIndex
CREATE INDEX "outbox_events_processedAt_availableAt_idx" ON "outbox_events"("processedAt", "availableAt");

-- CreateIndex
CREATE INDEX "outbox_events_facilityId_occurredAt_idx" ON "outbox_events"("facilityId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_eventType_eventId_key" ON "outbox_events"("eventType", "eventId");

-- CreateIndex
CREATE INDEX "idempotency_keys_expiresAt_idx" ON "idempotency_keys"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_facilityId_key_key" ON "idempotency_keys"("facilityId", "key");

-- CreateIndex
CREATE INDEX "notifications_userId_readAt_createdAt_idx" ON "notifications"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_userId_eventId_key" ON "notifications"("userId", "eventId");

-- CreateIndex
CREATE INDEX "patients_facilityId_lastName_firstName_idx" ON "patients"("facilityId", "lastName", "firstName");

-- CreateIndex
CREATE INDEX "patients_facilityId_phoneHash_idx" ON "patients"("facilityId", "phoneHash");

-- CreateIndex
CREATE INDEX "patients_facilityId_emailHash_idx" ON "patients"("facilityId", "emailHash");

-- CreateIndex
CREATE INDEX "patients_facilityId_registeredAt_idx" ON "patients"("facilityId", "registeredAt");

-- CreateIndex
CREATE INDEX "patients_facilityId_deletedAt_idx" ON "patients"("facilityId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "patients_facilityId_emrId_key" ON "patients"("facilityId", "emrId");

-- CreateIndex
CREATE INDEX "allergens_facilityId_patientId_effectiveFrom_idx" ON "allergens"("facilityId", "patientId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "allergens_facilityId_allergen_idx" ON "allergens"("facilityId", "allergen");

-- CreateIndex
CREATE INDEX "medical_history_entries_facilityId_patientId_status_idx" ON "medical_history_entries"("facilityId", "patientId", "status");

-- CreateIndex
CREATE INDEX "medical_history_entries_facilityId_patientId_effectiveFrom_idx" ON "medical_history_entries"("facilityId", "patientId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "insurance_policies_facilityId_patientId_effectiveFrom_idx" ON "insurance_policies"("facilityId", "patientId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_policies_facilityId_policyNumber_key" ON "insurance_policies"("facilityId", "policyNumber");

-- CreateIndex
CREATE INDEX "patient_consents_facilityId_patientId_consentType_idx" ON "patient_consents"("facilityId", "patientId", "consentType");

-- CreateIndex
CREATE INDEX "clinics_facilityId_active_sortOrder_idx" ON "clinics"("facilityId", "active", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "clinics_facilityId_name_key" ON "clinics"("facilityId", "name");

-- CreateIndex
CREATE INDEX "resources_facilityId_kind_available_idx" ON "resources"("facilityId", "kind", "available");

-- CreateIndex
CREATE UNIQUE INDEX "resources_facilityId_name_key" ON "resources"("facilityId", "name");

-- CreateIndex
CREATE INDEX "appointments_facilityId_startsAt_idx" ON "appointments"("facilityId", "startsAt");

-- CreateIndex
CREATE INDEX "appointments_facilityId_state_startsAt_idx" ON "appointments"("facilityId", "state", "startsAt");

-- CreateIndex
CREATE INDEX "appointments_facilityId_patientId_startsAt_idx" ON "appointments"("facilityId", "patientId", "startsAt");

-- CreateIndex
CREATE INDEX "appointments_facilityId_clinicId_startsAt_idx" ON "appointments"("facilityId", "clinicId", "startsAt");

-- CreateIndex
CREATE INDEX "appointments_facilityId_clinicianId_startsAt_idx" ON "appointments"("facilityId", "clinicianId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_facilityId_appointmentId_key" ON "appointments"("facilityId", "appointmentId");

-- CreateIndex
CREATE INDEX "resource_bookings_facilityId_resourceId_startsAt_idx" ON "resource_bookings"("facilityId", "resourceId", "startsAt");

-- CreateIndex
CREATE INDEX "resource_bookings_facilityId_appointmentId_idx" ON "resource_bookings"("facilityId", "appointmentId");

-- CreateIndex
CREATE UNIQUE INDEX "encounters_appointmentId_key" ON "encounters"("appointmentId");

-- CreateIndex
CREATE INDEX "encounters_facilityId_scheduledAt_idx" ON "encounters"("facilityId", "scheduledAt");

-- CreateIndex
CREATE INDEX "encounters_facilityId_state_scheduledAt_idx" ON "encounters"("facilityId", "state", "scheduledAt");

-- CreateIndex
CREATE INDEX "encounters_facilityId_patientId_scheduledAt_idx" ON "encounters"("facilityId", "patientId", "scheduledAt");

-- CreateIndex
CREATE INDEX "encounters_facilityId_signedOff_idx" ON "encounters"("facilityId", "signedOff");

-- CreateIndex
CREATE UNIQUE INDEX "encounters_facilityId_encounterId_key" ON "encounters"("facilityId", "encounterId");

-- CreateIndex
CREATE INDEX "encounter_steps_facilityId_encounterId_idx" ON "encounter_steps"("facilityId", "encounterId");

-- CreateIndex
CREATE UNIQUE INDEX "encounter_steps_encounterId_stepNumber_key" ON "encounter_steps"("encounterId", "stepNumber");

-- CreateIndex
CREATE INDEX "diagnoses_facilityId_patientId_effectiveFrom_idx" ON "diagnoses"("facilityId", "patientId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "diagnoses_facilityId_encounterId_code_rank_key" ON "diagnoses"("facilityId", "encounterId", "code", "rank");

-- CreateIndex
CREATE INDEX "wards_facilityId_active_sortOrder_idx" ON "wards"("facilityId", "active", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "wards_facilityId_code_key" ON "wards"("facilityId", "code");

-- CreateIndex
CREATE INDEX "beds_facilityId_status_idx" ON "beds"("facilityId", "status");

-- CreateIndex
CREATE INDEX "beds_facilityId_wardId_status_idx" ON "beds"("facilityId", "wardId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "beds_facilityId_label_key" ON "beds"("facilityId", "label");

-- CreateIndex
CREATE INDEX "admissions_facilityId_patientId_admittedAt_idx" ON "admissions"("facilityId", "patientId", "admittedAt");

-- CreateIndex
CREATE INDEX "admissions_facilityId_bedId_idx" ON "admissions"("facilityId", "bedId");

-- CreateIndex
CREATE INDEX "admissions_facilityId_requestedAt_idx" ON "admissions"("facilityId", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "admissions_facilityId_admissionId_key" ON "admissions"("facilityId", "admissionId");

-- CreateIndex
CREATE INDEX "daily_bed_charges_facilityId_chargeDate_idx" ON "daily_bed_charges"("facilityId", "chargeDate");

-- CreateIndex
CREATE UNIQUE INDEX "daily_bed_charges_admissionId_chargeDate_key" ON "daily_bed_charges"("admissionId", "chargeDate");

-- CreateIndex
CREATE INDEX "vital_readings_facilityId_patientId_recordedAt_idx" ON "vital_readings"("facilityId", "patientId", "recordedAt");

-- CreateIndex
CREATE INDEX "vital_readings_facilityId_admissionId_recordedAt_idx" ON "vital_readings"("facilityId", "admissionId", "recordedAt");

-- CreateIndex
CREATE INDEX "vital_readings_facilityId_recordedAt_idx" ON "vital_readings"("facilityId", "recordedAt");

-- CreateIndex
CREATE INDEX "clinical_tasks_facilityId_status_idx" ON "clinical_tasks"("facilityId", "status");

-- CreateIndex
CREATE INDEX "clinical_tasks_facilityId_patientId_status_idx" ON "clinical_tasks"("facilityId", "patientId", "status");

-- CreateIndex
CREATE INDEX "clinical_tasks_facilityId_admissionId_status_idx" ON "clinical_tasks"("facilityId", "admissionId", "status");

-- CreateIndex
CREATE INDEX "mar_entries_facilityId_patientId_dueAt_idx" ON "mar_entries"("facilityId", "patientId", "dueAt");

-- CreateIndex
CREATE INDEX "mar_entries_facilityId_status_dueAt_idx" ON "mar_entries"("facilityId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "mar_entries_facilityId_admissionId_dueAt_idx" ON "mar_entries"("facilityId", "admissionId", "dueAt");

-- CreateIndex
CREATE INDEX "mar_entries_facilityId_prescriptionLineId_idx" ON "mar_entries"("facilityId", "prescriptionLineId");

-- CreateIndex
CREATE INDEX "fluid_entries_facilityId_patientId_recordedAt_idx" ON "fluid_entries"("facilityId", "patientId", "recordedAt");

-- CreateIndex
CREATE INDEX "fluid_entries_facilityId_admissionId_recordedAt_idx" ON "fluid_entries"("facilityId", "admissionId", "recordedAt");

-- CreateIndex
CREATE INDEX "special_events_facilityId_at_idx" ON "special_events"("facilityId", "at");

-- CreateIndex
CREATE INDEX "special_events_facilityId_patientId_at_idx" ON "special_events"("facilityId", "patientId", "at");

-- CreateIndex
CREATE INDEX "lab_tests_facilityId_department_active_idx" ON "lab_tests"("facilityId", "department", "active");

-- CreateIndex
CREATE UNIQUE INDEX "lab_tests_facilityId_name_key" ON "lab_tests"("facilityId", "name");

-- CreateIndex
CREATE INDEX "lab_panels_facilityId_active_idx" ON "lab_panels"("facilityId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "lab_panels_facilityId_name_key" ON "lab_panels"("facilityId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "lab_requests_billLineId_key" ON "lab_requests"("billLineId");

-- CreateIndex
CREATE INDEX "lab_requests_facilityId_state_requestedAt_idx" ON "lab_requests"("facilityId", "state", "requestedAt");

-- CreateIndex
CREATE INDEX "lab_requests_facilityId_patientId_requestedAt_idx" ON "lab_requests"("facilityId", "patientId", "requestedAt");

-- CreateIndex
CREATE INDEX "lab_requests_facilityId_priority_state_idx" ON "lab_requests"("facilityId", "priority", "state");

-- CreateIndex
CREATE INDEX "lab_requests_facilityId_hasCriticalResult_idx" ON "lab_requests"("facilityId", "hasCriticalResult");

-- CreateIndex
CREATE UNIQUE INDEX "lab_requests_facilityId_labRequestId_key" ON "lab_requests"("facilityId", "labRequestId");

-- CreateIndex
CREATE INDEX "lab_panel_requests_facilityId_panelId_idx" ON "lab_panel_requests"("facilityId", "panelId");

-- CreateIndex
CREATE UNIQUE INDEX "lab_panel_requests_panelRequestId_panelId_key" ON "lab_panel_requests"("panelRequestId", "panelId");

-- CreateIndex
CREATE INDEX "lab_results_facilityId_labRequestId_idx" ON "lab_results"("facilityId", "labRequestId");

-- CreateIndex
CREATE INDEX "lab_results_facilityId_isCritical_idx" ON "lab_results"("facilityId", "isCritical");

-- CreateIndex
CREATE INDEX "imaging_investigations_facilityId_modality_active_idx" ON "imaging_investigations"("facilityId", "modality", "active");

-- CreateIndex
CREATE UNIQUE INDEX "imaging_investigations_facilityId_name_key" ON "imaging_investigations"("facilityId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "imaging_requests_billLineId_key" ON "imaging_requests"("billLineId");

-- CreateIndex
CREATE INDEX "imaging_requests_facilityId_state_requestedAt_idx" ON "imaging_requests"("facilityId", "state", "requestedAt");

-- CreateIndex
CREATE INDEX "imaging_requests_facilityId_patientId_requestedAt_idx" ON "imaging_requests"("facilityId", "patientId", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "imaging_requests_facilityId_imagingRequestId_key" ON "imaging_requests"("facilityId", "imagingRequestId");

-- CreateIndex
CREATE INDEX "drugs_facilityId_active_idx" ON "drugs"("facilityId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "drugs_facilityId_generic_brand_strength_key" ON "drugs"("facilityId", "generic", "brand", "strength");

-- CreateIndex
CREATE INDEX "drug_batches_facilityId_drugId_expiryDate_idx" ON "drug_batches"("facilityId", "drugId", "expiryDate");

-- CreateIndex
CREATE INDEX "drug_batches_facilityId_expiryDate_idx" ON "drug_batches"("facilityId", "expiryDate");

-- CreateIndex
CREATE UNIQUE INDEX "drug_batches_facilityId_drugId_batchNo_key" ON "drug_batches"("facilityId", "drugId", "batchNo");

-- CreateIndex
CREATE INDEX "drug_stock_moves_facilityId_drugId_occurredAt_idx" ON "drug_stock_moves"("facilityId", "drugId", "occurredAt");

-- CreateIndex
CREATE INDEX "drug_stock_moves_facilityId_batchId_idx" ON "drug_stock_moves"("facilityId", "batchId");

-- CreateIndex
CREATE UNIQUE INDEX "prescriptions_billLineId_key" ON "prescriptions"("billLineId");

-- CreateIndex
CREATE INDEX "prescriptions_facilityId_state_writtenAt_idx" ON "prescriptions"("facilityId", "state", "writtenAt");

-- CreateIndex
CREATE INDEX "prescriptions_facilityId_patientId_writtenAt_idx" ON "prescriptions"("facilityId", "patientId", "writtenAt");

-- CreateIndex
CREATE UNIQUE INDEX "prescriptions_facilityId_prescriptionId_key" ON "prescriptions"("facilityId", "prescriptionId");

-- CreateIndex
CREATE INDEX "prescription_lines_facilityId_prescriptionId_idx" ON "prescription_lines"("facilityId", "prescriptionId");

-- CreateIndex
CREATE INDEX "procedure_types_facilityId_category_active_idx" ON "procedure_types"("facilityId", "category", "active");

-- CreateIndex
CREATE UNIQUE INDEX "procedure_types_facilityId_name_key" ON "procedure_types"("facilityId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "procedure_requests_billLineId_key" ON "procedure_requests"("billLineId");

-- CreateIndex
CREATE INDEX "procedure_requests_facilityId_status_requestedAt_idx" ON "procedure_requests"("facilityId", "status", "requestedAt");

-- CreateIndex
CREATE INDEX "procedure_requests_facilityId_patientId_requestedAt_idx" ON "procedure_requests"("facilityId", "patientId", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "procedure_requests_facilityId_procedureId_key" ON "procedure_requests"("facilityId", "procedureId");

-- CreateIndex
CREATE INDEX "procedure_resources_facilityId_procedureId_idx" ON "procedure_resources"("facilityId", "procedureId");

-- CreateIndex
CREATE INDEX "procedure_consumables_facilityId_procedureId_idx" ON "procedure_consumables"("facilityId", "procedureId");

-- CreateIndex
CREATE INDEX "procedure_medications_facilityId_procedureId_idx" ON "procedure_medications"("facilityId", "procedureId");

-- CreateIndex
CREATE INDEX "procedure_notes_facilityId_procedureId_at_idx" ON "procedure_notes"("facilityId", "procedureId", "at");

-- CreateIndex
CREATE INDEX "procedure_checklist_items_facilityId_procedureId_idx" ON "procedure_checklist_items"("facilityId", "procedureId");

-- CreateIndex
CREATE UNIQUE INDEX "procedure_checklist_items_procedureId_label_key" ON "procedure_checklist_items"("procedureId", "label");

-- CreateIndex
CREATE INDEX "consumable_requests_facilityId_state_requestedAt_idx" ON "consumable_requests"("facilityId", "state", "requestedAt");

-- CreateIndex
CREATE INDEX "consumable_requests_facilityId_patientId_requestedAt_idx" ON "consumable_requests"("facilityId", "patientId", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "consumable_requests_facilityId_consumableRequestId_key" ON "consumable_requests"("facilityId", "consumableRequestId");

-- CreateIndex
CREATE INDEX "bill_lines_facilityId_billed_orderedAt_idx" ON "bill_lines"("facilityId", "billed", "orderedAt");

-- CreateIndex
CREATE INDEX "bill_lines_facilityId_patientId_billed_idx" ON "bill_lines"("facilityId", "patientId", "billed");

-- CreateIndex
CREATE INDEX "bill_lines_facilityId_tab_billed_idx" ON "bill_lines"("facilityId", "tab", "billed");

-- CreateIndex
CREATE INDEX "bill_lines_facilityId_invoiceId_idx" ON "bill_lines"("facilityId", "invoiceId");

-- CreateIndex
CREATE INDEX "bill_lines_facilityId_claimId_idx" ON "bill_lines"("facilityId", "claimId");

-- CreateIndex
CREATE UNIQUE INDEX "bill_lines_facilityId_sourceType_sourceId_category_descript_key" ON "bill_lines"("facilityId", "sourceType", "sourceId", "category", "description");

-- CreateIndex
CREATE INDEX "invoices_facilityId_patientId_issuedAt_idx" ON "invoices"("facilityId", "patientId", "issuedAt");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_facilityId_invoiceNumber_key" ON "invoices"("facilityId", "invoiceNumber");

-- CreateIndex
CREATE INDEX "payments_facilityId_invoiceId_receivedAt_idx" ON "payments"("facilityId", "invoiceId", "receivedAt");

-- CreateIndex
CREATE INDEX "payments_facilityId_patientId_receivedAt_idx" ON "payments"("facilityId", "patientId", "receivedAt");

-- CreateIndex
CREATE INDEX "claims_facilityId_state_raisedAt_idx" ON "claims"("facilityId", "state", "raisedAt");

-- CreateIndex
CREATE INDEX "claims_facilityId_patientId_idx" ON "claims"("facilityId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "claims_facilityId_claimId_key" ON "claims"("facilityId", "claimId");

-- CreateIndex
CREATE INDEX "write_offs_facilityId_requestedAt_idx" ON "write_offs"("facilityId", "requestedAt");

-- CreateIndex
CREATE INDEX "fee_items_facilityId_active_category_idx" ON "fee_items"("facilityId", "active", "category");

-- CreateIndex
CREATE UNIQUE INDEX "fee_items_facilityId_code_key" ON "fee_items"("facilityId", "code");

-- CreateIndex
CREATE INDEX "payment_transactions_facilityId_invoiceId_idx" ON "payment_transactions"("facilityId", "invoiceId");

-- CreateIndex
CREATE INDEX "payment_transactions_facilityId_status_createdAt_idx" ON "payment_transactions"("facilityId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_facilityId_providerReference_key" ON "payment_transactions"("facilityId", "providerReference");

-- CreateIndex
CREATE INDEX "inventory_items_facilityId_active_category_idx" ON "inventory_items"("facilityId", "active", "category");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_facilityId_code_key" ON "inventory_items"("facilityId", "code");

-- CreateIndex
CREATE INDEX "inventory_stores_facilityId_active_idx" ON "inventory_stores"("facilityId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stores_facilityId_code_key" ON "inventory_stores"("facilityId", "code");

-- CreateIndex
CREATE INDEX "inventory_suppliers_facilityId_active_idx" ON "inventory_suppliers"("facilityId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_suppliers_facilityId_code_key" ON "inventory_suppliers"("facilityId", "code");

-- CreateIndex
CREATE INDEX "inventory_stock_moves_facilityId_itemId_occurredAt_idx" ON "inventory_stock_moves"("facilityId", "itemId", "occurredAt");

-- CreateIndex
CREATE INDEX "inventory_stock_moves_facilityId_storeId_occurredAt_idx" ON "inventory_stock_moves"("facilityId", "storeId", "occurredAt");

-- CreateIndex
CREATE INDEX "inventory_stock_levels_facilityId_storeId_idx" ON "inventory_stock_levels"("facilityId", "storeId");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stock_levels_facilityId_itemId_storeId_key" ON "inventory_stock_levels"("facilityId", "itemId", "storeId");

-- CreateIndex
CREATE INDEX "physiotherapy_sessions_facilityId_patientId_idx" ON "physiotherapy_sessions"("facilityId", "patientId");

-- CreateIndex
CREATE INDEX "physiotherapy_sessions_facilityId_bookedAt_idx" ON "physiotherapy_sessions"("facilityId", "bookedAt");

-- CreateIndex
CREATE UNIQUE INDEX "physiotherapy_sessions_facilityId_physiotherapyId_key" ON "physiotherapy_sessions"("facilityId", "physiotherapyId");

-- CreateIndex
CREATE UNIQUE INDEX "antenatal_enrollments_patientId_key" ON "antenatal_enrollments"("patientId");

-- CreateIndex
CREATE INDEX "antenatal_enrollments_facilityId_bookedAt_idx" ON "antenatal_enrollments"("facilityId", "bookedAt");

-- CreateIndex
CREATE INDEX "antenatal_enrollments_facilityId_edd_idx" ON "antenatal_enrollments"("facilityId", "edd");

-- CreateIndex
CREATE INDEX "fetal_monitoring_records_facilityId_recordedAt_idx" ON "fetal_monitoring_records"("facilityId", "recordedAt");

-- CreateIndex
CREATE INDEX "fetal_monitoring_records_facilityId_patientId_recordedAt_idx" ON "fetal_monitoring_records"("facilityId", "patientId", "recordedAt");

-- CreateIndex
CREATE UNIQUE INDEX "fetal_monitoring_records_facilityId_fetalMonitoringId_key" ON "fetal_monitoring_records"("facilityId", "fetalMonitoringId");

-- CreateIndex
CREATE INDEX "fetal_monitoring_decelerations_facilityId_recordId_sequence_idx" ON "fetal_monitoring_decelerations"("facilityId", "recordId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "medical_reports_billLineId_key" ON "medical_reports"("billLineId");

-- CreateIndex
CREATE INDEX "medical_reports_facilityId_state_requestedAt_idx" ON "medical_reports"("facilityId", "state", "requestedAt");

-- CreateIndex
CREATE INDEX "medical_reports_facilityId_patientId_requestedAt_idx" ON "medical_reports"("facilityId", "patientId", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "medical_reports_facilityId_reportId_key" ON "medical_reports"("facilityId", "reportId");

-- CreateIndex
CREATE INDEX "medical_report_notes_facilityId_reportId_at_idx" ON "medical_report_notes"("facilityId", "reportId", "at");

-- CreateIndex
CREATE INDEX "referral_companies_facilityId_active_idx" ON "referral_companies"("facilityId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "referral_companies_facilityId_name_key" ON "referral_companies"("facilityId", "name");

-- CreateIndex
CREATE INDEX "referrals_facilityId_companyId_createdAt_idx" ON "referrals"("facilityId", "companyId", "createdAt");

-- CreateIndex
CREATE INDEX "referrals_facilityId_responseDueAt_idx" ON "referrals"("facilityId", "responseDueAt");

-- CreateIndex
CREATE INDEX "external_referral_imports_facilityId_batchId_idx" ON "external_referral_imports"("facilityId", "batchId");

-- CreateIndex
CREATE INDEX "external_referral_imports_facilityId_status_idx" ON "external_referral_imports"("facilityId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "external_referral_imports_facilityId_companyId_externalId_key" ON "external_referral_imports"("facilityId", "companyId", "externalId");

-- CreateIndex
CREATE INDEX "referral_import_batches_facilityId_requestedAt_idx" ON "referral_import_batches"("facilityId", "requestedAt");

-- CreateIndex
CREATE INDEX "attachments_facilityId_ownerType_ownerId_idx" ON "attachments"("facilityId", "ownerType", "ownerId");

-- CreateIndex
CREATE INDEX "attachments_facilityId_patientId_idx" ON "attachments"("facilityId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_facilityId_key_key" ON "attachments"("facilityId", "key");

-- CreateIndex
CREATE INDEX "_AttachmentToImagingRequest_B_index" ON "_AttachmentToImagingRequest"("B");

-- CreateIndex
CREATE INDEX "_AttachmentToProcedureRequest_B_index" ON "_AttachmentToProcedureRequest"("B");

-- CreateIndex
CREATE INDEX "_AttachmentToMedicalReport_B_index" ON "_AttachmentToMedicalReport"("B");

-- AddForeignKey
ALTER TABLE "user_facilities" ADD CONSTRAINT "user_facilities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_facilities" ADD CONSTRAINT "user_facilities_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_facilities" ADD CONSTRAINT "user_facilities_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_facilities" ADD CONSTRAINT "user_facilities_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "user_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_categories" ADD CONSTRAINT "user_categories_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "roles_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "permissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verification_tokens" ADD CONSTRAINT "verification_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "id_counters" ADD CONSTRAINT "id_counters_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allergens" ADD CONSTRAINT "allergens_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_history_entries" ADD CONSTRAINT "medical_history_entries_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_consents" ADD CONSTRAINT "patient_consents_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_consents" ADD CONSTRAINT "patient_consents_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient_consents" ADD CONSTRAINT "patient_consents_witnessStaffId_fkey" FOREIGN KEY ("witnessStaffId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinics" ADD CONSTRAINT "clinics_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resources" ADD CONSTRAINT "resources_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinicianId_fkey" FOREIGN KEY ("clinicianId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_roomResourceId_fkey" FOREIGN KEY ("roomResourceId") REFERENCES "resources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_referralCompanyId_fkey" FOREIGN KEY ("referralCompanyId") REFERENCES "referral_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_bookings" ADD CONSTRAINT "resource_bookings_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "resources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_bookings" ADD CONSTRAINT "resource_bookings_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_bookings" ADD CONSTRAINT "resource_bookings_procedureId_fkey" FOREIGN KEY ("procedureId") REFERENCES "procedure_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resource_bookings" ADD CONSTRAINT "resource_bookings_imagingRequestId_fkey" FOREIGN KEY ("imagingRequestId") REFERENCES "imaging_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_clinicianId_fkey" FOREIGN KEY ("clinicianId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounters" ADD CONSTRAINT "encounters_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounter_steps" ADD CONSTRAINT "encounter_steps_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnoses" ADD CONSTRAINT "diagnoses_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wards" ADD CONSTRAINT "wards_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "beds" ADD CONSTRAINT "beds_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "beds" ADD CONSTRAINT "beds_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "wards"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admissions" ADD CONSTRAINT "admissions_bedId_fkey" FOREIGN KEY ("bedId") REFERENCES "beds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_bed_charges" ADD CONSTRAINT "daily_bed_charges_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_bed_charges" ADD CONSTRAINT "daily_bed_charges_billLineId_fkey" FOREIGN KEY ("billLineId") REFERENCES "bill_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vital_readings" ADD CONSTRAINT "vital_readings_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vital_readings" ADD CONSTRAINT "vital_readings_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vital_readings" ADD CONSTRAINT "vital_readings_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vital_readings" ADD CONSTRAINT "vital_readings_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_tasks" ADD CONSTRAINT "clinical_tasks_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_tasks" ADD CONSTRAINT "clinical_tasks_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_tasks" ADD CONSTRAINT "clinical_tasks_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinical_tasks" ADD CONSTRAINT "clinical_tasks_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mar_entries" ADD CONSTRAINT "mar_entries_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mar_entries" ADD CONSTRAINT "mar_entries_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mar_entries" ADD CONSTRAINT "mar_entries_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mar_entries" ADD CONSTRAINT "mar_entries_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mar_entries" ADD CONSTRAINT "mar_entries_administeredById_fkey" FOREIGN KEY ("administeredById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "admissions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fluid_entries" ADD CONSTRAINT "fluid_entries_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "special_events" ADD CONSTRAINT "special_events_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "special_events" ADD CONSTRAINT "special_events_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_tests" ADD CONSTRAINT "lab_tests_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_tests" ADD CONSTRAINT "lab_tests_panelId_fkey" FOREIGN KEY ("panelId") REFERENCES "lab_panels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_panels" ADD CONSTRAINT "lab_panels_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_orderedById_fkey" FOREIGN KEY ("orderedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_testId_fkey" FOREIGN KEY ("testId") REFERENCES "lab_tests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_panelId_fkey" FOREIGN KEY ("panelId") REFERENCES "lab_panels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_requests" ADD CONSTRAINT "lab_requests_billLineId_fkey" FOREIGN KEY ("billLineId") REFERENCES "bill_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_panel_requests" ADD CONSTRAINT "lab_panel_requests_panelId_fkey" FOREIGN KEY ("panelId") REFERENCES "lab_panels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_panel_requests" ADD CONSTRAINT "lab_panel_requests_labRequestId_fkey" FOREIGN KEY ("labRequestId") REFERENCES "lab_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_labRequestId_fkey" FOREIGN KEY ("labRequestId") REFERENCES "lab_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_testId_fkey" FOREIGN KEY ("testId") REFERENCES "lab_tests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_performedById_fkey" FOREIGN KEY ("performedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_investigations" ADD CONSTRAINT "imaging_investigations_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_requests" ADD CONSTRAINT "imaging_requests_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_requests" ADD CONSTRAINT "imaging_requests_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_requests" ADD CONSTRAINT "imaging_requests_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_requests" ADD CONSTRAINT "imaging_requests_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_requests" ADD CONSTRAINT "imaging_requests_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "imaging_investigations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_requests" ADD CONSTRAINT "imaging_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imaging_requests" ADD CONSTRAINT "imaging_requests_billLineId_fkey" FOREIGN KEY ("billLineId") REFERENCES "bill_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drugs" ADD CONSTRAINT "drugs_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_batches" ADD CONSTRAINT "drug_batches_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_batches" ADD CONSTRAINT "drug_batches_drugId_fkey" FOREIGN KEY ("drugId") REFERENCES "drugs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_stock_moves" ADD CONSTRAINT "drug_stock_moves_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_stock_moves" ADD CONSTRAINT "drug_stock_moves_drugId_fkey" FOREIGN KEY ("drugId") REFERENCES "drugs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_stock_moves" ADD CONSTRAINT "drug_stock_moves_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "drug_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drug_stock_moves" ADD CONSTRAINT "drug_stock_moves_performedById_fkey" FOREIGN KEY ("performedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_prescribedById_fkey" FOREIGN KEY ("prescribedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_billLineId_fkey" FOREIGN KEY ("billLineId") REFERENCES "bill_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescription_lines" ADD CONSTRAINT "prescription_lines_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "prescriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prescription_lines" ADD CONSTRAINT "prescription_lines_drugId_fkey" FOREIGN KEY ("drugId") REFERENCES "drugs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_types" ADD CONSTRAINT "procedure_types_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_requests" ADD CONSTRAINT "procedure_requests_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_requests" ADD CONSTRAINT "procedure_requests_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_requests" ADD CONSTRAINT "procedure_requests_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_requests" ADD CONSTRAINT "procedure_requests_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "encounters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_requests" ADD CONSTRAINT "procedure_requests_procedureTypeId_fkey" FOREIGN KEY ("procedureTypeId") REFERENCES "procedure_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_requests" ADD CONSTRAINT "procedure_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_requests" ADD CONSTRAINT "procedure_requests_billLineId_fkey" FOREIGN KEY ("billLineId") REFERENCES "bill_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_resources" ADD CONSTRAINT "procedure_resources_procedureId_fkey" FOREIGN KEY ("procedureId") REFERENCES "procedure_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_consumables" ADD CONSTRAINT "procedure_consumables_procedureId_fkey" FOREIGN KEY ("procedureId") REFERENCES "procedure_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_medications" ADD CONSTRAINT "procedure_medications_procedureId_fkey" FOREIGN KEY ("procedureId") REFERENCES "procedure_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_notes" ADD CONSTRAINT "procedure_notes_procedureId_fkey" FOREIGN KEY ("procedureId") REFERENCES "procedure_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "procedure_checklist_items" ADD CONSTRAINT "procedure_checklist_items_procedureId_fkey" FOREIGN KEY ("procedureId") REFERENCES "procedure_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consumable_requests" ADD CONSTRAINT "consumable_requests_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consumable_requests" ADD CONSTRAINT "consumable_requests_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consumable_requests" ADD CONSTRAINT "consumable_requests_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consumable_requests" ADD CONSTRAINT "consumable_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "claims"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "write_offs" ADD CONSTRAINT "write_offs_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stores" ADD CONSTRAINT "inventory_stores_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_suppliers" ADD CONSTRAINT "inventory_suppliers_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock_moves" ADD CONSTRAINT "inventory_stock_moves_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock_moves" ADD CONSTRAINT "inventory_stock_moves_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "inventory_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock_moves" ADD CONSTRAINT "inventory_stock_moves_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "inventory_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock_levels" ADD CONSTRAINT "inventory_stock_levels_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock_levels" ADD CONSTRAINT "inventory_stock_levels_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "inventory_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stock_levels" ADD CONSTRAINT "inventory_stock_levels_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "inventory_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physiotherapy_sessions" ADD CONSTRAINT "physiotherapy_sessions_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physiotherapy_sessions" ADD CONSTRAINT "physiotherapy_sessions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physiotherapy_sessions" ADD CONSTRAINT "physiotherapy_sessions_therapistId_fkey" FOREIGN KEY ("therapistId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "antenatal_enrollments" ADD CONSTRAINT "antenatal_enrollments_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "antenatal_enrollments" ADD CONSTRAINT "antenatal_enrollments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "antenatal_enrollments" ADD CONSTRAINT "antenatal_enrollments_obstetricianId_fkey" FOREIGN KEY ("obstetricianId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fetal_monitoring_records" ADD CONSTRAINT "fetal_monitoring_records_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fetal_monitoring_records" ADD CONSTRAINT "fetal_monitoring_records_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fetal_monitoring_decelerations" ADD CONSTRAINT "fetal_monitoring_decelerations_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "fetal_monitoring_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_reports" ADD CONSTRAINT "medical_reports_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_reports" ADD CONSTRAINT "medical_reports_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_reports" ADD CONSTRAINT "medical_reports_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_reports" ADD CONSTRAINT "medical_reports_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_reports" ADD CONSTRAINT "medical_reports_referralCompanyId_fkey" FOREIGN KEY ("referralCompanyId") REFERENCES "referral_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_reports" ADD CONSTRAINT "medical_reports_billLineId_fkey" FOREIGN KEY ("billLineId") REFERENCES "bill_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_report_notes" ADD CONSTRAINT "medical_report_notes_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "medical_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_companies" ADD CONSTRAINT "referral_companies_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "referral_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_referral_imports" ADD CONSTRAINT "external_referral_imports_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_referral_imports" ADD CONSTRAINT "external_referral_imports_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "referral_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_referral_imports" ADD CONSTRAINT "external_referral_imports_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_referral_imports" ADD CONSTRAINT "external_referral_imports_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "referral_import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_import_batches" ADD CONSTRAINT "referral_import_batches_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AttachmentToImagingRequest" ADD CONSTRAINT "_AttachmentToImagingRequest_A_fkey" FOREIGN KEY ("A") REFERENCES "attachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AttachmentToImagingRequest" ADD CONSTRAINT "_AttachmentToImagingRequest_B_fkey" FOREIGN KEY ("B") REFERENCES "imaging_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AttachmentToProcedureRequest" ADD CONSTRAINT "_AttachmentToProcedureRequest_A_fkey" FOREIGN KEY ("A") REFERENCES "attachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AttachmentToProcedureRequest" ADD CONSTRAINT "_AttachmentToProcedureRequest_B_fkey" FOREIGN KEY ("B") REFERENCES "procedure_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AttachmentToMedicalReport" ADD CONSTRAINT "_AttachmentToMedicalReport_A_fkey" FOREIGN KEY ("A") REFERENCES "attachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AttachmentToMedicalReport" ADD CONSTRAINT "_AttachmentToMedicalReport_B_fkey" FOREIGN KEY ("B") REFERENCES "medical_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
