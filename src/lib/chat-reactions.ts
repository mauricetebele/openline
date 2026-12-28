/**
 * Chat message reactions — thumbs up / thumbs down only.
 * One reaction per user per message; the API toggles or switches that row.
 */
export const CHAT_REACTION_EMOJIS = ['👍', '👎'] as const
export type ChatReactionEmoji = (typeof CHAT_REACTION_EMOJIS)[number]

export type ChatReactionSummary = {
  emoji: ChatReactionEmoji
  count: number
  mine: boolean
  names: string[]
}

export type ChatReactionRow = {
  emoji: string
  userId: string
  user: { name: string }
}

export function isChatReactionEmoji(value: unknown): value is ChatReactionEmoji {
  return value === '👍' || value === '👎'
}

/** Collapse reaction rows into compact per-emoji summaries for the chat UI. */
export function summarizeChatReactions(rows: ChatReactionRow[], meId: string): ChatReactionSummary[] {
  const buckets: Record<ChatReactionEmoji, ChatReactionSummary> = {
    '👍': { emoji: '👍', count: 0, mine: false, names: [] },
    '👎': { emoji: '👎', count: 0, mine: false, names: [] },
  }
  for (const row of rows) {
    if (!isChatReactionEmoji(row.emoji)) continue
    const bucket = buckets[row.emoji]
    bucket.count += 1
    bucket.names.push(row.user.name)
    if (row.userId === meId) bucket.mine = true
  }
  return CHAT_REACTION_EMOJIS.map(emoji => buckets[emoji]).filter(r => r.count > 0)
}

/** Optimistic local toggle matching the reaction API (on / off / switch). */
export function applyOptimisticReaction(
  current: ChatReactionSummary[],
  emoji: ChatReactionEmoji,
  myName: string,
): ChatReactionSummary[] {
  const next = CHAT_REACTION_EMOJIS.map(e => {
    const existing = current.find(r => r.emoji === e)
    return existing
      ? { ...existing, names: [...existing.names] }
      : { emoji: e, count: 0, mine: false, names: [] as string[] }
  })
  const target = next.find(r => r.emoji === emoji)!
  const opposite = next.find(r => r.emoji !== emoji)!

  if (target.mine) {
    target.mine = false
    target.count = Math.max(0, target.count - 1)
    target.names = target.names.filter(n => n !== myName)
  } else {
    if (opposite.mine) {
      opposite.mine = false
      opposite.count = Math.max(0, opposite.count - 1)
      opposite.names = opposite.names.filter(n => n !== myName)
    }
    target.mine = true
    target.count += 1
    if (!target.names.includes(myName)) target.names.push(myName)
  }

  return next.filter(r => r.count > 0)
}
