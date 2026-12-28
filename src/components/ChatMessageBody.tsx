'use client'

import { clsx } from 'clsx'
import { splitChatTextWithLinks } from '@/lib/chat-linkify'

/** Selectable chat body with http(s) URLs turned into new-tab links. */
export function ChatMessageBody({ text, mine }: { text: string; mine: boolean }) {
  const segments = splitChatTextWithLinks(text)
  return (
    <div
      className="whitespace-pre-wrap break-words select-text"
      style={{
        WebkitUserSelect: 'text',
        userSelect: 'text',
        WebkitTouchCallout: 'default',
      }}
    >
      {segments.map((seg, i) =>
        seg.type === 'text' ? (
          <span key={i}>{seg.value}</span>
        ) : (
          <a
            key={i}
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            className={clsx(
              'underline break-all',
              mine ? 'text-white' : 'text-amazon-blue dark:text-blue-300',
            )}
            onClick={e => e.stopPropagation()}
          >
            {seg.value}
          </a>
        ),
      )}
    </div>
  )
}
