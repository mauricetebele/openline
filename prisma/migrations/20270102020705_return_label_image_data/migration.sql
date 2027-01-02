-- Store the raw UPS PNG alongside the PDF so labels can be downloaded as JPEG.
ALTER TABLE "return_labels" ADD COLUMN IF NOT EXISTS "labelImageData" TEXT;
