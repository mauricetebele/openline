/**
 * Deterministic fallback for "Title for the Newly Created ASIN":
 * swap each difference's reference value for the new value in the reference title.
 */
import type { RenewedAsinDifference } from './types'

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function variantsOf(value: string): string[] {
  const trimmed = value.trim()
  if (!trimmed) return []
  const out = new Set<string>([trimmed])
  const compact = trimmed.replace(/\s+/g, '')
  if (compact !== trimmed) out.add(compact)
  const gb = trimmed.match(/^(\d+)\s*GB$/i)
  if (gb) {
    out.add(`${gb[1]}GB`)
    out.add(`${gb[1]} GB`)
    out.add(`${gb[1]}gb`)
  }
  return Array.from(out).sort((a, b) => b.length - a.length)
}

function replaceOnceInsensitive(haystack: string, needle: string, replacement: string): { text: string; replaced: boolean } {
  if (!needle) return { text: haystack, replaced: false }
  const re = new RegExp(escapeRegExp(needle), 'i')
  if (!re.test(haystack)) return { text: haystack, replaced: false }
  return { text: haystack.replace(re, replacement), replaced: true }
}

/**
 * Apply differences to the reference title. Longer reference values are tried
 * first so "128GB" wins over "128". Unmatched rows are left unchanged.
 */
export function fallbackNewTitle(referenceTitle: string, differences: RenewedAsinDifference[]): string {
  let title = referenceTitle.trim()
  if (!title) return ''

  const rows = differences
    .filter(d => d.referenceValue.trim() && d.newValue.trim() && d.referenceValue.trim() !== d.newValue.trim())
    .slice()
    .sort((a, b) => b.referenceValue.trim().length - a.referenceValue.trim().length)

  for (const row of rows) {
    let replaced = false
    for (const variant of variantsOf(row.referenceValue)) {
      const next = replaceOnceInsensitive(title, variant, row.newValue.trim())
      if (next.replaced) {
        title = next.text
        replaced = true
        break
      }
    }
  }

  return title
}

/** Prefer an explicit title, then Nori's proposal, then the deterministic swap. */
export function resolveNewTitle(opts: {
  newTitle?: string | null
  proposedTitle?: string | null
  referenceTitle: string
  differences: RenewedAsinDifference[]
}): string {
  const explicit = opts.newTitle?.trim()
  if (explicit) return explicit
  const proposed = opts.proposedTitle?.trim()
  if (proposed) return proposed
  return fallbackNewTitle(opts.referenceTitle, opts.differences)
}
