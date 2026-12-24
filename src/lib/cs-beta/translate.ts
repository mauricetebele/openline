/**
 * On-demand English translation of a CS Beta proposed response.
 * Uses the existing Anthropic key. Never writes proposedResponse / approvedResponse.
 */
import { getAnthropicKey } from '@/lib/ai-config'
import { detectCsBetaLanguage, languageDisplayName } from './language'

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5'
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'

export type CsBetaEnglishTranslation = {
  english: string
  language: string
}

function parseTranslationJson(raw: string): CsBetaEnglishTranslation | null {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    const parsed = JSON.parse(trimmed) as { english?: unknown; language?: unknown }
    const english = typeof parsed.english === 'string' ? parsed.english.trim() : ''
    const language = typeof parsed.language === 'string' ? parsed.language.trim() : ''
    if (!english) return null
    return { english, language: language || 'the original language' }
  } catch {
    return null
  }
}

export async function translateCsBetaTextToEnglish(text: string): Promise<CsBetaEnglishTranslation> {
  const source = text.trim()
  if (!source) throw new Error('There is no proposed response to translate.')

  const detected = detectCsBetaLanguage(source)
  if (detected.isEnglish) {
    return { english: source, language: 'English' }
  }

  const apiKey = await getAnthropicKey()
  if (!apiKey) {
    throw new Error('AI is not configured — add an Anthropic API key in Settings to translate this response.')
  }

  const res = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      system: [
        'You translate Amazon buyer-support replies into English for an internal admin preview.',
        'Return ONLY a JSON object with keys "language" and "english".',
        '"language" is the source language name in English, e.g. "Spanish".',
        '"english" is a faithful English translation of the full reply.',
        'Preserve meaning, names, order IDs, tracking numbers, and line breaks.',
        'Do not add commentary, quotes, or markdown.',
      ].join(' '),
      messages: [{ role: 'user', content: source }],
    }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Translation failed (${res.status})${body ? `: ${body.slice(0, 180)}` : ''}`)
  }
  const payload = await res.json() as { content?: { type?: string; text?: string }[] }
  const raw = (payload.content ?? []).filter(b => b.type === 'text').map(b => b.text ?? '').join('\n')
  const parsed = parseTranslationJson(raw)
  if (!parsed) throw new Error('Translation returned an unexpected response. Try again.')
  return {
    english: parsed.english,
    language: languageDisplayName(parsed.language, detected.name),
  }
}
