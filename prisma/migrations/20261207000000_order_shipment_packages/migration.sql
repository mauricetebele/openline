-- Per-package tracking for manual shipments. Additive — non-breaking.

-- CreateTable
CREATE TABLE "order_shipment_packages" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "carrier" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "cost" DECIMAL(12,2),
    "sequence" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_shipment_packages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_shipment_packages_orderId_idx" ON "order_shipment_packages"("orderId");

-- AddForeignKey
ALTER TABLE "order_shipment_packages" ADD CONSTRAINT "order_shipment_packages_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
