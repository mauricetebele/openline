-- Internal notes per marketplace order. Additive, nullable.
ALTER TABLE "orders" ADD COLUMN "internalNotes" TEXT;
