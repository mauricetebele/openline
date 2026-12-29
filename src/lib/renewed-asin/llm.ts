/**
 * Claude match step for Renewed ASIN lookup. Reuses the existing Anthropic
 * key sources: Settings AI config / ANTHROPIC_API_KEY, then the Ask AI panel key.
 */
import { prisma } from '@/lib/prisma'
import { decrypt } from '@/lib/crypto'
import { getAnthropicKey } from '@/lib/ai-config'
import type { CatalogCandidate, InternalProductAttrs, LlmMatchClient } from './types'

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
const DEFAULT_MODEL = 'claude-sonnet-5'

export async function resolveAnthropicKey(): Promise<string | null> {
  const fromConfig = await getAnthropicKey()
  if (fromConfig) return fromConfig
  const s = await prisma.storeSettings.findUnique({
    where: { id: 'singleton' },
    select: { anthropicApiKeyEnc: true },
  }).catch(() => null)
  if (s?.anthropicApiKeyEnc) {
    try { return decrypt(s.anthropicApiKeyEnc) } catch { /* unreadable */ }
  }
  return process.env.ANTHROPIC_API_KEY || null
}

export function buildMatchPrompt(attrs: InternalProductAttrs, candidates: CatalogCandidate[]): { system: string; user: string } {
  const system = [
    'You match an internal refurbished electronics product to the correct Amazon Renewed catalog ASIN.',
    'Pick the single best ASIN from the candidate list. Prefer titles that contain "Renewed".',
    'If a candidate is "Renewed Premium", you may still pick it, but say so in the reasoning.',
    'Compare brand, model, storage, color, and carrier. List every mismatch.',
    'If none of the candidates is a credible Renewed match, set asin to null and confidence to 0.',
    'Return ONLY a JSON object with keys:',
    'asin (string|null), title (string|null), confidence (0-100 integer), reasoning (string),',
    'mismatches (string array, e.g. "storage differs"),',
    'runnerUps (array of up to 3 objects with asin, title, confidence, reasoning, mismatches).',
    'Use only ASINs from the candidate list. Do not invent ASINs.',
  ].join(' ')

  const user = JSON.stringify({
    product: {
      sku: attrs.sku,
      description: attrs.description,
      brand: attrs.brand,
      model: attrs.model,
      storage: attrs.storage,
      ram: attrs.ram,
      color: attrs.color,
      carrier: attrs.carrier,
      grade: attrs.grade,
      upc: attrs.upc,
    },
    candidates: candidates.slice(0, 15).map(c => ({
      asin: c.asin,
      title: c.title,
      brand: c.brand,
      color: c.color,
      storage: c.storage,
      carrier: c.carrier,
      renewed: c.renewed,
      renewedPremium: c.renewedPremium,
      identifiers: c.identifiers,
    })),
  })

  return { system, user }
}

export function createAnthropicMatchClient(apiKey: string, model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL): LlmMatchClient {
  return {
    async complete(system: string, user: string): Promise<string> {
      const res = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: 1200,
          system,
          messages: [{ role: 'user', content: user }],
        }),
      })
      if (!res.ok) {
        const t = await res.text().catch(() => '')
        throw new Error(`Anthropic API ${res.status}: ${t.slice(0, 240)}`)
      }
      const payload = await res.json() as { content?: { type?: string; text?: string }[] }
      return (payload.content ?? []).filter(b => b.type === 'text').map(b => b.text ?? '').join('\n').trim()
    },
  }
}
