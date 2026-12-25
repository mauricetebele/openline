-- Group chat: nullable DM columns + group fields + participants.
ALTER TABLE "chat_conversations" ADD COLUMN "isGroup" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "chat_conversations" ADD COLUMN "title" TEXT;
ALTER TABLE "chat_conversations" ADD COLUMN "createdById" TEXT;
ALTER TABLE "chat_conversations" ALTER COLUMN "user1Id" DROP NOT NULL;
ALTER TABLE "chat_conversations" ALTER COLUMN "user2Id" DROP NOT NULL;

CREATE TABLE "chat_participants" (
  "id" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "lastReadAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_participants_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "chat_participants_conversationId_userId_key" ON "chat_participants"("conversationId", "userId");
CREATE INDEX "chat_participants_userId_idx" ON "chat_participants"("userId");
ALTER TABLE "chat_participants" ADD CONSTRAINT "chat_participants_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "chat_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
