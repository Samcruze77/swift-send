-- CreateEnum
CREATE TYPE "ShopifyConnectionStatus" AS ENUM ('ACTIVE', 'REVOKED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "ShopifyOrderMode" AS ENUM ('SWIFTSEND_SHIPPING_ONLY', 'ALL_PAID');

-- CreateEnum
CREATE TYPE "ShopifyReceiptStatus" AS ENUM ('RECEIVED', 'DONE', 'IGNORED', 'NEEDS_ATTENTION', 'RETRY', 'DEAD');

-- CreateEnum
CREATE TYPE "ShopifySyncStatus" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'RETRY', 'DEAD');

-- CreateTable
CREATE TABLE "ShopifyConnection" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "status" "ShopifyConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "accessTokenEnc" TEXT,
    "scopes" TEXT[],
    "apiVersion" TEXT NOT NULL,
    "mode" "ShopifyOrderMode" NOT NULL DEFAULT 'SWIFTSEND_SHIPPING_ONLY',
    "shippingMatch" TEXT NOT NULL DEFAULT 'swiftsend',
    "pickupAddress" TEXT,
    "pickupLat" DOUBLE PRECISION,
    "pickupLng" DOUBLE PRECISION,
    "pickupZone" TEXT,
    "pickupContactName" TEXT,
    "pickupContactPhone" TEXT,
    "syncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "webhookIds" JSONB,
    "pausedUntil" TIMESTAMP(3),
    "lastWebhookAt" TIMESTAMP(3),
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMP(3),
    "disconnectReason" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopifyConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopifyInstallState" (
    "id" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopifyInstallState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopifyWebhookReceipt" (
    "id" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "eventId" TEXT,
    "topic" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "connectionId" TEXT,
    "businessId" TEXT,
    "status" "ShopifyReceiptStatus" NOT NULL DEFAULT 'RECEIVED',
    "payload" JSONB,
    "summary" JSONB,
    "shopifyOrderId" TEXT,
    "deliveryId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "triggeredAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "ShopifyWebhookReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopifyOrderLink" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL,
    "orderName" TEXT,
    "deliveryId" TEXT NOT NULL,
    "shopifyFulfillmentId" TEXT,
    "lastSyncedStatus" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "cancelOutcome" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopifyOrderLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopifySyncJob" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "targetStatus" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" "ShopifySyncStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "ShopifySyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShopifyConnection_businessId_status_idx" ON "ShopifyConnection"("businessId", "status");

-- CreateIndex
CREATE INDEX "ShopifyConnection_shopDomain_status_idx" ON "ShopifyConnection"("shopDomain", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyInstallState_stateHash_key" ON "ShopifyInstallState"("stateHash");

-- CreateIndex
CREATE INDEX "ShopifyInstallState_expiresAt_idx" ON "ShopifyInstallState"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyWebhookReceipt_webhookId_key" ON "ShopifyWebhookReceipt"("webhookId");

-- CreateIndex
CREATE INDEX "ShopifyWebhookReceipt_status_nextAttemptAt_idx" ON "ShopifyWebhookReceipt"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "ShopifyWebhookReceipt_connectionId_receivedAt_idx" ON "ShopifyWebhookReceipt"("connectionId", "receivedAt");

-- CreateIndex
CREATE INDEX "ShopifyWebhookReceipt_shopDomain_receivedAt_idx" ON "ShopifyWebhookReceipt"("shopDomain", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyOrderLink_deliveryId_key" ON "ShopifyOrderLink"("deliveryId");

-- CreateIndex
CREATE INDEX "ShopifyOrderLink_businessId_idx" ON "ShopifyOrderLink"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyOrderLink_connectionId_shopifyOrderId_key" ON "ShopifyOrderLink"("connectionId", "shopifyOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifySyncJob_dedupeKey_key" ON "ShopifySyncJob"("dedupeKey");

-- CreateIndex
CREATE INDEX "ShopifySyncJob_status_nextAttemptAt_idx" ON "ShopifySyncJob"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "ShopifySyncJob_linkId_createdAt_idx" ON "ShopifySyncJob"("linkId", "createdAt");

-- AddForeignKey
ALTER TABLE "ShopifyConnection" ADD CONSTRAINT "ShopifyConnection_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopifyWebhookReceipt" ADD CONSTRAINT "ShopifyWebhookReceipt_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ShopifyConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopifyOrderLink" ADD CONSTRAINT "ShopifyOrderLink_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ShopifyConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopifySyncJob" ADD CONSTRAINT "ShopifySyncJob_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "ShopifyOrderLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- a shop can be ACTIVE for exactly one business at a time (prevents one business claiming another business shop)
CREATE UNIQUE INDEX "ShopifyConnection_active_shop_key" ON "ShopifyConnection"("shopDomain") WHERE "status" = 'ACTIVE';
