-- Nori "retrieve_labels": label-upload metadata + order association on Nori requests.
-- Fully idempotent (safe to re-run).

ALTER TABLE "order_label_uploads" ADD COLUMN IF NOT EXISTS "fileName" TEXT;
ALTER TABLE "order_label_uploads" ADD COLUMN IF NOT EXISTS "carrier" TEXT;
ALTER TABLE "order_label_uploads" ADD COLUMN IF NOT EXISTS "contentHash" TEXT;
ALTER TABLE "order_label_uploads" ADD COLUMN IF NOT EXISTS "requestId" TEXT;
ALTER TABLE "order_label_uploads" ADD COLUMN IF NOT EXISTS "source" TEXT;

CREATE INDEX IF NOT EXISTS "order_label_uploads_orderId_contentHash_idx" ON "order_label_uploads"("orderId", "contentHash");

ALTER TABLE "nori_requests" ADD COLUMN IF NOT EXISTS "orderId" TEXT;

CREATE INDEX IF NOT EXISTS "nori_requests_orderId_idx" ON "nori_requests"("orderId");
