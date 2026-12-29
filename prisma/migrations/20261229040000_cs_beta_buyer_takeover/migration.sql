-- CreateTable
CREATE TABLE "cs_beta_buyer_takeovers" (
    "id" TEXT NOT NULL,
    "buyerAlias" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "takenOverById" TEXT,
    "takenOverByLabel" TEXT,
    "takenOverAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "releasedByLabel" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cs_beta_buyer_takeovers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cs_beta_buyer_takeovers_buyerAlias_key" ON "cs_beta_buyer_takeovers"("buyerAlias");

-- CreateIndex
CREATE INDEX "cs_beta_buyer_takeovers_active_idx" ON "cs_beta_buyer_takeovers"("active");
