-- Internal chat: message kind (MESSAGE | NUDGE).
ALTER TABLE "chat_messages" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'MESSAGE';
