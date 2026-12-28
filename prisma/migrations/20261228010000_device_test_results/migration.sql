-- On-device functional test results (iPhone/Android test app).
CREATE TABLE "device_test_results" (
  "id" TEXT NOT NULL,
  "udid" TEXT,
  "serialNumber" TEXT,
  "imei" TEXT,
  "platform" TEXT NOT NULL DEFAULT 'ios',
  "appVersion" TEXT,
  "overallStatus" TEXT NOT NULL DEFAULT 'INCOMPLETE',
  "passCount" INTEGER NOT NULL DEFAULT 0,
  "failCount" INTEGER NOT NULL DEFAULT 0,
  "skipCount" INTEGER NOT NULL DEFAULT 0,
  "results" JSONB NOT NULL,
  "scannedByUserId" TEXT,
  "inventorySerialId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "device_test_results_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "device_test_results_serialNumber_idx" ON "device_test_results"("serialNumber");
CREATE INDEX "device_test_results_imei_idx" ON "device_test_results"("imei");
CREATE INDEX "device_test_results_createdAt_idx" ON "device_test_results"("createdAt");
