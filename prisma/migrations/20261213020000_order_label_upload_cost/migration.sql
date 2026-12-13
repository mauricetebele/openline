-- Per-label shipping cost for manually-uploaded labels.
ALTER TABLE "order_label_uploads" ADD COLUMN "cost" DECIMAL(12,2);
