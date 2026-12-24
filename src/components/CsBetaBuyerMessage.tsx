'use client'

import { useState } from 'react'
import { extractBuyerWrittenMessage } from '@/lib/cs-beta/buyer-message'

export default function CsBetaBuyerMessage({ bodyText }: { bodyText: string }) {
  const extracted = extractBuyerWrittenMessage(bodyText)
  const [open, setOpen] = useState(false)

  if (!extracted.stripped) {
    return (
      <p className="text-sm lg:text-xs text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">
        {bodyText}
      </p>
    )
  }

  return (
    <div className="space-y-2 min-w-0">
      <div className="rounded-md border-l-4 border-amber-500 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-400 px-2.5 py-2">
        <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-200 mb-1">
          Buyer message
        </div>
        <p className="text-sm lg:text-[13px] leading-relaxed text-gray-900 dark:text-gray-50 whitespace-pre-wrap break-words font-medium">
          {extracted.buyerText}
        </p>
      </div>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="text-[11px] font-medium text-amazon-blue hover:underline underline-offset-2"
      >
        {open ? 'Hide full original email' : 'Show full original email'}
      </button>
      {open && (
        <pre className="text-[11px] leading-relaxed text-gray-500 dark:text-gray-400 whitespace-pre-wrap break-words bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 rounded-md px-2.5 py-2 font-sans">
          {extracted.originalText}
        </pre>
      )}
    </div>
  )
}
