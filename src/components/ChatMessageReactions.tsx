'use client'

import { clsx } from 'clsx'
import type { ChatReactionEmoji, ChatReactionSummary } from '@/lib/chat-reactions'

export function ChatMessageReactions({
  reactions,
  alignEnd,
  onToggle,
  revealOnHover = false,
  expanded,
}: {
  reactions: ChatReactionSummary[]
  alignEnd: boolean
  onToggle: (emoji: ChatReactionEmoji) => void
  // Desktop: empty (zero-count) react buttons stay hidden until the message row
  // (a `group`) is hovered. Mobile (touch, no hover): pass `expanded` — the
  // empty buttons show only when it's true (tap-to-reveal). Reactions that
  // already have a count remain visible either way.
  revealOnHover?: boolean
  expanded?: boolean
}) {
  const hasAny = reactions.some(r => (r.count ?? 0) > 0)
  return (
    <div className={clsx('flex flex-wrap items-center gap-1', (hasAny || revealOnHover) ? 'mt-0.5' : '', alignEnd ? 'justify-end' : 'justify-start')}>
      {(['👍', '👎'] as const).map(emoji => {
        const row = reactions.find(r => r.emoji === emoji)
        const mine = !!row?.mine
        const count = row?.count ?? 0
        const empty = count === 0
        return (
          <button
            key={emoji}
            type="button"
            title={row?.names.length ? row.names.join(', ') : (emoji === '👍' ? 'Thumbs up' : 'Thumbs down')}
            aria-label={emoji === '👍' ? 'Thumbs up' : 'Thumbs down'}
            aria-pressed={mine}
            onClick={() => onToggle(emoji)}
            className={clsx(
              'inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[11px] leading-none transition-opacity',
              // Empty buttons: tap-to-reveal on mobile (expanded) uses display so
              // it reflows only on a deliberate tap; hover-reveal on desktop uses
              // VISIBILITY (keeps its space) so the message never shifts on hover.
              !empty ? ''
                : expanded !== undefined ? (expanded ? '' : 'hidden')
                : revealOnHover ? 'invisible group-hover:visible focus-visible:visible'
                : '',
              mine
                ? 'border-amazon-blue bg-blue-50 text-amazon-blue dark:bg-blue-900/40 dark:text-blue-200'
                : count > 0
                  ? 'border-gray-200 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200'
                  : 'border-transparent bg-transparent text-gray-400 hover:border-gray-200 hover:bg-white dark:hover:border-gray-700 dark:hover:bg-gray-800',
            )}
          >
            <span aria-hidden>{emoji}</span>
            {count > 0 && <span className="font-semibold tabular-nums">{count}</span>}
          </button>
        )
      })}
    </div>
  )
}
