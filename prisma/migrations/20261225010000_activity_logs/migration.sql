-- Per-user site activity log.
CREATE TABLE "activity_logs" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "userLabel" TEXT NOT NULL,
  "role" TEXT,
  "path" TEXT NOT NULL,
  "label" TEXT,
  "surface" TEXT NOT NULL DEFAULT 'web',
  "method" TEXT NOT NULL DEFAULT 'VIEW',
  "ip" TEXT,
  "userAgent" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activity_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "activity_logs_userId_createdAt_idx" ON "activity_logs"("userId", "createdAt");
CREATE INDEX "activity_logs_createdAt_idx" ON "activity_logs"("createdAt");
