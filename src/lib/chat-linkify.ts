/**
 * Split chat message text into plain-text and http(s) link segments.
 * Pure helper — no HTML. Callers render React nodes from the result.
 */

export type ChatTextSegment =
  | { type: 'text'; value: string }
  | { type: 'link'; value: string; href: string }

const CANDIDATE_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi

const TRAILING_PUNCT = new Set(['.', ',', '!', '?', ';', ':', "'", '"', '”', '’', '…'])

function countChar(s: string, ch: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) if (s[i] === ch) n += 1
  return n
}

/** Drop trailing sentence punctuation, keeping balanced (), [], {} inside the URL. */
export function stripChatUrlTrailingPunctuation(raw: string): { core: string; trailing: string } {
  let end = raw.length
  while (end > 0) {
    const ch = raw[end - 1]
    if (TRAILING_PUNCT.has(ch)) {
      end -= 1
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const open = ch === ')' ? '(' : ch === ']' ? '[' : '{'
      const slice = raw.slice(0, end)
      if (countChar(slice, ch) > countChar(slice, open)) {
        end -= 1
        continue
      }
    }
    break
  }
  return { core: raw.slice(0, end), trailing: raw.slice(end) }
}

/** Return a safe http(s) href, or null if the candidate is not a usable URL. */
export function toSafeChatHref(display: string): string | null {
  const trimmed = display.trim()
  if (!trimmed) return null
  const candidate = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    // Bare "www." / "https://" with no real host.
    if (/^www\.$/i.test(parsed.hostname) || parsed.hostname === 'www') return null
    return candidate
  } catch {
    return null
  }
}

/**
 * Find http(s) and www. URLs in chat text. Unsafe schemes (javascript:, data:,
 * file:, …) are left as ordinary text.
 */
export function splitChatTextWithLinks(text: string): ChatTextSegment[] {
  if (!text) return []

  const segments: ChatTextSegment[] = []
  let lastIndex = 0
  CANDIDATE_RE.lastIndex = 0

  const pushText = (value: string) => {
    if (!value) return
    const prev = segments[segments.length - 1]
    if (prev?.type === 'text') prev.value += value
    else segments.push({ type: 'text', value })
  }

  let match: RegExpExecArray | null
  while ((match = CANDIDATE_RE.exec(text)) !== null) {
    const raw = match[0]
    const start = match.index
    if (start > lastIndex) pushText(text.slice(lastIndex, start))

    const { core, trailing } = stripChatUrlTrailingPunctuation(raw)
    const href = core ? toSafeChatHref(core) : null
    if (href) {
      segments.push({ type: 'link', value: core, href })
      if (trailing) pushText(trailing)
    } else {
      pushText(raw)
    }
    lastIndex = start + raw.length
  }

  if (lastIndex < text.length) pushText(text.slice(lastIndex))
  return segments
}
