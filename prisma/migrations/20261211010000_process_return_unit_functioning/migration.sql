-- Processor functional check for returned units. Additive, nullable.
ALTER TABLE "process_return_units" ADD COLUMN "functioning" TEXT;
ALTER TABLE "process_return_units" ADD COLUMN "issueNote" TEXT;
