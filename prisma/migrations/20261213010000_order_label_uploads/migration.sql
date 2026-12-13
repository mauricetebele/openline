-- Manually-uploaded shipping labels (one reformatted 4×6 PDF per unit).
CREATE TABLE "order_label_uploads" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "labelData" TEXT NOT NULL,
    "trackingNumber" TEXT,
    "sequence" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_label_uploads_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "order_label_uploads_orderId_idx" ON "order_label_uploads"("orderId");

ALTER TABLE "order_label_uploads" ADD CONSTRAINT "order_label_uploads_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
