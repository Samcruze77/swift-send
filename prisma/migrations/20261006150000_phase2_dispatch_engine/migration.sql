-- CreateEnum
CREATE TYPE "DeliverySource" AS ENUM ('WEB', 'MOBILE', 'API');

-- CreateEnum
CREATE TYPE "AssignmentStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'REVOKED', 'CANCELLED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ProofType" AS ENUM ('PICKUP_PHOTO', 'DELIVERY_PHOTO', 'SIGNATURE');

-- AlterEnum
ALTER TYPE "ReviewType" ADD VALUE 'CUSTOMER_TO_RIDER';

-- AlterTable
ALTER TABLE "Delivery" ADD COLUMN     "apiKeyId" TEXT,
ADD COLUMN     "branchId" TEXT,
ADD COLUMN     "dispatchAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "externalReference" TEXT,
ADD COLUMN     "failedAt" TIMESTAMP(3),
ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "metadata" JSONB,
ADD COLUMN     "quoteId" TEXT,
ADD COLUMN     "returnedAt" TIMESTAMP(3),
ADD COLUMN     "searchStartedAt" TIMESTAMP(3),
ADD COLUMN     "source" "DeliverySource" NOT NULL DEFAULT 'WEB';

-- AlterTable
ALTER TABLE "Rider" ADD COLUMN     "lastSeenAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "DispatchAssignment" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" "AssignmentStatus" NOT NULL DEFAULT 'OFFERED',
    "strategy" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "reason" TEXT,
    "activeDeliveryKey" TEXT,
    "activeRiderKey" TEXT,

    CONSTRAINT "DispatchAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProofOfDelivery" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "type" "ProofType" NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "capturedByUserId" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProofOfDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryQuote" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "businessId" TEXT,
    "request" JSONB NOT NULL,
    "pricing" JSONB NOT NULL,
    "totalFareNgn" DECIMAL(10,2) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "deliveryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "deliveryId" TEXT,
    "businessId" TEXT,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DispatchAssignment_activeDeliveryKey_key" ON "DispatchAssignment"("activeDeliveryKey");

-- CreateIndex
CREATE UNIQUE INDEX "DispatchAssignment_activeRiderKey_key" ON "DispatchAssignment"("activeRiderKey");

-- CreateIndex
CREATE INDEX "DispatchAssignment_deliveryId_offeredAt_idx" ON "DispatchAssignment"("deliveryId", "offeredAt");

-- CreateIndex
CREATE INDEX "DispatchAssignment_riderId_status_idx" ON "DispatchAssignment"("riderId", "status");

-- CreateIndex
CREATE INDEX "DispatchAssignment_status_expiresAt_idx" ON "DispatchAssignment"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "ProofOfDelivery_deliveryId_createdAt_idx" ON "ProofOfDelivery"("deliveryId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryQuote_deliveryId_key" ON "DeliveryQuote"("deliveryId");

-- CreateIndex
CREATE INDEX "DeliveryQuote_userId_createdAt_idx" ON "DeliveryQuote"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "DeliveryQuote_businessId_createdAt_idx" ON "DeliveryQuote"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_processedAt_createdAt_idx" ON "OutboxEvent"("processedAt", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_businessId_createdAt_idx" ON "OutboxEvent"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "Delivery_status_searchStartedAt_idx" ON "Delivery"("status", "searchStartedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_businessId_externalReference_key" ON "Delivery"("businessId", "externalReference");

-- CreateIndex
CREATE UNIQUE INDEX "Review_deliveryId_reviewType_key" ON "Review"("deliveryId", "reviewType");

-- AddForeignKey
ALTER TABLE "DispatchAssignment" ADD CONSTRAINT "DispatchAssignment_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DispatchAssignment" ADD CONSTRAINT "DispatchAssignment_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "Rider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProofOfDelivery" ADD CONSTRAINT "ProofOfDelivery_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

