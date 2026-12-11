-- Add a serial-history event type for diagnostics readings. Additive enum value.
ALTER TYPE "SerialEventType" ADD VALUE IF NOT EXISTS 'DIAGNOSTIC_SCAN';
