-- AlterTable
ALTER TABLE "SavedAddress" ADD COLUMN     "userId" TEXT,
ALTER COLUMN "businessId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "SavedAddress_userId_idx" ON "SavedAddress"("userId");

-- AddForeignKey
ALTER TABLE "SavedAddress" ADD CONSTRAINT "SavedAddress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- exactly one owner per saved address
ALTER TABLE "SavedAddress" ADD CONSTRAINT "SavedAddress_one_owner" CHECK (("businessId" IS NOT NULL AND "userId" IS NULL) OR ("businessId" IS NULL AND "userId" IS NOT NULL));
