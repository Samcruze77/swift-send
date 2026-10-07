-- CreateEnum
CREATE TYPE "WooConnectionStatus" AS ENUM ('ACTIVE', 'REVOKED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "WooOrderMode" AS ENUM ('SWIFTSEND_SHIPPING_ONLY', 'ALL_PAID');

-- CreateEnum
CREATE TYPE "WooReceiptStatus" AS ENUM ('RECEIVED', 'DONE', 'IGNORED', 'NEEDS_ATTENTION', 'RETRY', 'DEAD');

-- CreateEnum
CREATE TYPE "WooSyncStatus" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'RETRY', 'DEAD');

-- CreateTable
CREATE TABLE "WooConnection" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "siteUrl" TEXT NOT NULL,
    "status" "WooConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "consumerKeyEnc" TEXT,
    "consumerSecretEnc" TEXT,
    "webhookSecretEnc" TEXT,
    "mode" "WooOrderMode" NOT NULL DEFAULT 'SWIFTSEND_SHIPPING_ONLY',
    "shippingMatch" TEXT NOT NULL DEFAULT 'swiftsend',
    "pickupAddress" TEXT,
    "pickupLat" DOUBLE PRECISION,
    "pickupLng" DOUBLE PRECISION,
    "pickupZone" TEXT,
    "pickupContactName" TEXT,
    "pickupContactPhone" TEXT,
    "defaultWeightKg" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "syncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "completeOnDelivery" BOOLEAN NOT NULL DEFAULT true,
    "webhookIds" JSONB,
    "pausedUntil" TIMESTAMP(3),
    "lastWebhookAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMP(3),
    "disconnectReason" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WooConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WooWebhookReceipt" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "wcDeliveryId" TEXT,
    "topic" TEXT NOT NULL,
    "status" "WooReceiptStatus" NOT NULL DEFAULT 'RECEIVED',
    "payload" JSONB,
    "summary" JSONB,
    "wooOrderId" TEXT,
    "deliveryId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "WooWebhookReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WooOrderLink" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "wooOrderId" TEXT NOT NULL,
    "orderNumber" TEXT,
    "deliveryId" TEXT NOT NULL,
    "lastSyncedStatus" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "cancelOutcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WooOrderLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WooSyncJob" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "targetStatus" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" "WooSyncStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "WooSyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WooConnection_businessId_status_idx" ON "WooConnection"("businessId", "status");

-- CreateIndex
CREATE INDEX "WooConnection_siteUrl_status_idx" ON "WooConnection"("siteUrl", "status");

-- CreateIndex
CREATE INDEX "WooWebhookReceipt_status_nextAttemptAt_idx" ON "WooWebhookReceipt"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "WooWebhookReceipt_connectionId_receivedAt_idx" ON "WooWebhookReceipt"("connectionId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WooWebhookReceipt_connectionId_dedupeKey_key" ON "WooWebhookReceipt"("connectionId", "dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "WooOrderLink_deliveryId_key" ON "WooOrderLink"("deliveryId");

-- CreateIndex
CREATE INDEX "WooOrderLink_businessId_idx" ON "WooOrderLink"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "WooOrderLink_connectionId_wooOrderId_key" ON "WooOrderLink"("connectionId", "wooOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "WooSyncJob_dedupeKey_key" ON "WooSyncJob"("dedupeKey");

-- CreateIndex
CREATE INDEX "WooSyncJob_status_nextAttemptAt_idx" ON "WooSyncJob"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "WooSyncJob_linkId_createdAt_idx" ON "WooSyncJob"("linkId", "createdAt");

-- AddForeignKey
ALTER TABLE "WooConnection" ADD CONSTRAINT "WooConnection_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WooWebhookReceipt" ADD CONSTRAINT "WooWebhookReceipt_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "WooConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WooOrderLink" ADD CONSTRAINT "WooOrderLink_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "WooConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WooSyncJob" ADD CONSTRAINT "WooSyncJob_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "WooOrderLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A store may be ACTIVE for only one business at a time (the application checks first; this closes the race).
CREATE UNIQUE INDEX "WooConnection_active_site_key" ON "WooConnection"("siteUrl") WHERE "status" = 'ACTIVE';
