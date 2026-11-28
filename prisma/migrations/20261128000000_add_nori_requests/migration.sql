CREATE TABLE "nori_requests" (
  "id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "result" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "nori_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "nori_requests_createdAt_idx" ON "nori_requests"("createdAt");
