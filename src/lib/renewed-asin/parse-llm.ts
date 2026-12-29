/**
 * Parse the LLM's Renewed-ASIN match JSON and fall back to a deterministic
 * attribute overlap score when the model is unavailable or returns junk.
 */
import type { AsinMatchPick, CatalogCandidate, InternalProductAttrs } from './types'

export interface LlmMatchPayload {
  asin: string | null
  title: string | null
  confidence: number
  reasoning: string
  mismatches: string[]
  runnerUps: Array<{ asin: string; title?: string; confidence?: number; reasoning?: string; mismatches?: string[] }>
}

function clampConfidence(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n)
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(100, Math.round(v)))
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.map(x => String(x).trim()).filter(Boolean)
}

export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
    throw new Error('LLM response was not JSON')
  }
}

export function parseLlmMatchResponse(raw: string): LlmMatchPayload {
  const parsed = extractJsonObject(raw) as Record<string, unknown>
  const asinRaw = parsed.asin == null || parsed.asin === '' ? null : String(parsed.asin).trim().toUpperCase()
  const asin = asinRaw && /^[A-Z0-9]{10}$/.test(asinRaw) ? asinRaw : null
  const runnerUpsRaw = Array.isArray(parsed.runnerUps) ? parsed.runnerUps : Array.isArray(parsed.runnersUp) ? parsed.runnersUp : []
  const runnerUps = runnerUpsRaw.slice(0, 3).map((r: unknown) => {
    const row = (r ?? {}) as Record<string, unknown>
    return {
      asin: String(row.asin ?? '').trim().toUpperCase(),
      title: typeof row.title === 'string' ? row.title : undefined,
      confidence: row.confidence != null ? clampConfidence(row.confidence) : undefined,
      reasoning: typeof row.reasoning === 'string' ? row.reasoning : undefined,
      mismatches: asStringArray(row.mismatches),
    }
  }).filter(r => /^[A-Z0-9]{10}$/.test(r.asin))

  return {
    asin,
    title: typeof parsed.title === 'string' ? parsed.title : null,
    confidence: clampConfidence(parsed.confidence),
    reasoning: typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
      ? parsed.reasoning.trim()
      : 'No reasoning returned.',
    mismatches: asStringArray(parsed.mismatches),
    runnerUps,
  }
}

function norm(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function includesLoose(hay: string, needle: string | null): boolean {
  if (!needle) return true
  const h = norm(hay)
  const n = norm(needle)
  if (!n) return true
  if (h.includes(n)) return true
  // 128GB vs 128 GB
  const compactH = h.replace(/\s+/g, '')
  const compactN = n.replace(/\s+/g, '')
  return compactH.includes(compactN)
}

export function detectMismatches(attrs: InternalProductAttrs, candidate: CatalogCandidate): string[] {
  const mismatches: string[] = []
  const hay = `${candidate.title} ${candidate.storage ?? ''} ${candidate.color ?? ''} ${candidate.carrier ?? ''}`
  if (attrs.storage && !includesLoose(hay, attrs.storage) && !includesLoose(hay, attrs.storage.replace(/GB$/i, ' GB'))) {
    mismatches.push(`storage differs (product ${attrs.storage}${candidate.storage ? `, listing ${candidate.storage}` : ''})`)
  }
  if (attrs.color && !includesLoose(hay, attrs.color)) {
    mismatches.push(`color differs (product ${attrs.color}${candidate.color ? `, listing ${candidate.color}` : ''})`)
  }
  if (attrs.carrier && !includesLoose(hay, attrs.carrier) && !(attrs.carrier === 'Unlocked' && /\bunlocked\b/i.test(hay))) {
    mismatches.push(`carrier differs (product ${attrs.carrier}${candidate.carrier ? `, listing ${candidate.carrier}` : ''})`)
  }
  if (attrs.brand && candidate.brand && !includesLoose(candidate.brand, attrs.brand) && !includesLoose(candidate.title, attrs.brand)) {
    mismatches.push(`brand differs (product ${attrs.brand}, listing ${candidate.brand})`)
  }
  if (!candidate.renewed) mismatches.push('title does not say Renewed')
  return mismatches
}

export function scoreCandidate(attrs: InternalProductAttrs, candidate: CatalogCandidate): number {
  let score = 10
  if (candidate.renewed) score += 35
  if (candidate.renewedPremium) score += 5
  const hay = `${candidate.title} ${candidate.brand ?? ''} ${candidate.storage ?? ''} ${candidate.color ?? ''} ${candidate.carrier ?? ''}`
  if (attrs.brand && includesLoose(hay, attrs.brand)) score += 10
  if (attrs.model && includesLoose(hay, attrs.model)) score += 15
  if (attrs.storage && includesLoose(hay, attrs.storage)) score += 12
  if (attrs.color && includesLoose(hay, attrs.color)) score += 10
  if (attrs.carrier && includesLoose(hay, attrs.carrier)) score += 8
  score -= detectMismatches(attrs, candidate).length * 8
  return Math.max(0, Math.min(100, score))
}

function pickFromCandidate(
  candidate: CatalogCandidate,
  confidence: number,
  reasoning: string,
  mismatches: string[],
): AsinMatchPick {
  return {
    asin: candidate.asin,
    title: candidate.title,
    confidence: clampConfidence(confidence),
    reasoning,
    mismatches,
    renewedPremium: candidate.renewedPremium,
    imageUrl: candidate.imageUrl,
  }
}

export function heuristicMatch(
  attrs: InternalProductAttrs,
  candidates: CatalogCandidate[],
): { match: AsinMatchPick | null; runnerUps: AsinMatchPick[] } {
  if (!candidates.length) return { match: null, runnerUps: [] }
  const ranked = [...candidates]
    .map(c => ({ c, score: scoreCandidate(attrs, c), mismatches: detectMismatches(attrs, c) }))
    .sort((a, b) => b.score - a.score)

  const best = ranked[0]
  if (best.score < 25) return { match: null, runnerUps: [] }

  const match = pickFromCandidate(
    best.c,
    best.score,
    `Heuristic match on title and attributes (score ${best.score}).`,
    best.mismatches,
  )
  const runnerUps = ranked.slice(1, 4).map(r =>
    pickFromCandidate(r.c, r.score, `Runner-up heuristic score ${r.score}.`, r.mismatches),
  )
  return { match, runnerUps }
}

/** Bind LLM output to real catalog candidates; drop unknown ASINs. */
export function resolveLlmMatch(
  payload: LlmMatchPayload,
  attrs: InternalProductAttrs,
  candidates: CatalogCandidate[],
): { match: AsinMatchPick | null; runnerUps: AsinMatchPick[] } {
  const byAsin = new Map(candidates.map(c => [c.asin, c]))
  const toPick = (
    asin: string,
    confidence: number,
    reasoning: string,
    mismatches: string[] | undefined,
  ): AsinMatchPick | null => {
    const c = byAsin.get(asin)
    if (!c) return null
    const detected = detectMismatches(attrs, c)
    const merged = Array.from(new Set([...(mismatches ?? []), ...detected]))
    return pickFromCandidate(c, confidence, reasoning, merged)
  }

  const match = payload.asin
    ? toPick(payload.asin, payload.confidence, payload.reasoning, payload.mismatches)
    : null

  const runnerUps: AsinMatchPick[] = []
  for (const r of payload.runnerUps) {
    if (match && r.asin === match.asin) continue
    const pick = toPick(r.asin, r.confidence ?? 0, r.reasoning ?? 'Runner-up candidate.', r.mismatches)
    if (pick) runnerUps.push(pick)
    if (runnerUps.length >= 3) break
  }

  if (!match) {
    const fallback = heuristicMatch(attrs, candidates)
    return {
      match: fallback.match,
      runnerUps: runnerUps.length ? runnerUps : fallback.runnerUps,
    }
  }

  if (runnerUps.length === 0) {
    const fallback = heuristicMatch(attrs, candidates.filter(c => c.asin !== match.asin))
    return { match, runnerUps: fallback.runnerUps }
  }

  return { match, runnerUps }
}
