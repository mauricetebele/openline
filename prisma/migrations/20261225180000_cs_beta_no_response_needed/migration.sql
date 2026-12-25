-- CS Beta: mark a buyer thread as No Response Needed.
-- Idempotent enum addition. Apply this migration before using the new status.

ALTER TYPE "CsBetaThreadStatus" ADD VALUE IF NOT EXISTS 'NO_RESPONSE_NEEDED';
