-- CS Beta: per-user email notification toggle for new buyer messages.
ALTER TABLE "users" ADD COLUMN "csBetaEmailNotify" BOOLEAN NOT NULL DEFAULT false;
