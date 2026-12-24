-- Desktop tray app pairing tokens.
CREATE TABLE "desktop_tokens" (
  "id" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "label" TEXT,
  "lastSeenAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "desktop_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "desktop_tokens_token_key" ON "desktop_tokens"("token");
CREATE INDEX "desktop_tokens_userId_idx" ON "desktop_tokens"("userId");
