'use client'

import { extractBuyerWrittenMessage } from '@/lib/cs-beta/buyer-message'

/**
 * Renders an inbound Amazon buyer message with the buyer's ACTUAL written words
 * bolded (and lightly highlighted) in place, while the Amazon boilerplate around
 * it — order number, product/ASIN, template headers & footers — is dimmed but
 * left intact. Lets a reviewer spot the real message at a glance without combing
 * through the wrapper. When the buyer's words can't be confidently located, the
 * message is shown unchanged.
 */
export default function CsBetaBuyerMessage({ bodyText }: { bodyText: string }) {
  const extracted = extractBuyerWrittenMessage(bodyText)
  const normalized = (bodyText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  // The extractor slices the buyer's text contiguously from the original, so we
  // can find it to bold it in place.
  const idx = extracted.stripped && extracted.buyerText ? normalized.indexOf(extracted.buyerText) : -1

  if (idx < 0) {
    return (
      <p className="text-sm lg:text-xs text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">
        {bodyText}
      </p>
    )
  }

  const before = normalized.slice(0, idx)
  const mid = normalized.slice(idx, idx + extracted.buyerText.length)
  const after = normalized.slice(idx + extracted.buyerText.length)
  const dim = 'text-gray-400 dark:text-gray-500'

  return (
    <p className="text-sm lg:text-[13px] leading-relaxed whitespace-pre-wrap break-words">
      {before && <span className={dim}>{before}</span>}
      <strong className="font-bold text-gray-900 dark:text-gray-50 bg-amber-100 dark:bg-amber-500/25 rounded px-0.5 box-decoration-clone">
        {mid}
      </strong>
      {after && <span className={dim}>{after}</span>}
    </p>
  )
}
