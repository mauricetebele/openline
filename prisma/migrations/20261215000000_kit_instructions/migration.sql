-- Reusable kit/assembly instruction presets, assignable to many products.
CREATE TABLE "kit_instructions" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "kit_instructions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "kit_instructions_name_key" ON "kit_instructions"("name");

ALTER TABLE "products" ADD COLUMN "kitInstructionId" TEXT;

CREATE INDEX "products_kitInstructionId_idx" ON "products"("kitInstructionId");

ALTER TABLE "products" ADD CONSTRAINT "products_kitInstructionId_fkey" FOREIGN KEY ("kitInstructionId") REFERENCES "kit_instructions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
