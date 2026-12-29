/**
 * Renewed ASIN Lookup — query building, catalog response parsing, LLM JSON
 * parsing, and the lookup orchestrator with mocked SP-API + LLM.
 */
import { extractProductAttributes, expandModelToken } from '@/lib/renewed-asin/attributes'
import { buildCatalogQueries, catalogQueryLabel } from '@/lib/renewed-asin/queries'
import {
  isRenewedPremiumTitle,
  isRenewedTitle,
  parseCatalogSearchResponse,
  preferRenewedCandidates,
} from '@/lib/renewed-asin/parse-catalog'
import { parseLlmMatchResponse, resolveLlmMatch } from '@/lib/renewed-asin/parse-llm'
import { lookupRenewedAsin } from '@/lib/renewed-asin/lookup'
import type { CatalogSearchClient, LlmMatchClient } from '@/lib/renewed-asin/types'

const IPHONE = {
  id: 'prod_iphone',
  sku: 'IPHONE-13PROMAX-128-GREEN-UNLK-RW',
  description: 'Apple iPhone 13 Pro Max 128GB [Green] Unlocked',
}

const SEARCH_PAYLOAD = {
  numberOfResults: 3,
  items: [
    {
      asin: 'B0RENEWED1',
      summaries: [{
        marketplaceId: 'ATVPDKIKX0DER',
        itemName: 'Apple iPhone 13 Pro Max, 128GB, Green - Unlocked (Renewed)',
        brand: 'Apple',
        color: 'Green',
      }],
      attributes: { color: [{ value: 'Green' }] },
      identifiers: [{ marketplaceId: 'ATVPDKIKX0DER', identifiers: [{ identifierType: 'UPC', identifier: '123456789012' }] }],
      images: [{ marketplaceId: 'ATVPDKIKX0DER', images: [{ variant: 'MAIN', link: 'https://example.com/renewed.jpg', height: 500, width: 500 }] }],
    },
    {
      asin: 'B0PREMIUM1',
      summaries: [{
        marketplaceId: 'ATVPDKIKX0DER',
        itemName: 'Apple iPhone 13 Pro Max 128GB Green Unlocked Renewed Premium',
        brand: 'Apple',
      }],
      images: [{ marketplaceId: 'ATVPDKIKX0DER', images: [{ variant: 'MAIN', link: 'https://example.com/premium.jpg', height: 500, width: 500 }] }],
    },
    {
      asin: 'B0NEWPHONE',
      summaries: [{
        marketplaceId: 'ATVPDKIKX0DER',
        itemName: 'Apple iPhone 13 Pro Max, 128GB, Green - Unlocked',
        brand: 'Apple',
      }],
    },
    {
      asin: 'SHORT',
      summaries: [{ itemName: 'bad asin' }],
    },
  ],
}

describe('attribute extraction', () => {
  it('reads brand, model, storage, color, carrier, and grade from SKU + description', () => {
    const attrs = extractProductAttributes(IPHONE)
    expect(attrs.brand).toBe('Apple')
    expect(attrs.model).toMatch(/iPhone 13 Pro Max/i)
    expect(attrs.storage).toBe('128GB')
    expect(attrs.color).toBe('Green')
    expect(attrs.carrier).toBe('Unlocked')
    expect(attrs.grade).toBe('Renewed')
  })

  it('expands compact SKU model tokens', () => {
    expect(expandModelToken('13PROMAX')).toBe('13 Pro Max')
    expect(expandModelToken('16PRO')).toBe('16 Pro')
  })

  it('falls back to SKU tokens when the description is sparse', () => {
    const attrs = extractProductAttributes({
      id: 'p2',
      sku: 'PIXEL-8-128-HAZEL-UNLK-NIB',
      description: 'PIXEL-8-128-HAZEL-UNLK-NIB',
    })
    expect(attrs.brand).toBe('Google')
    expect(attrs.storage).toBe('128GB')
    expect(attrs.carrier).toBe('Unlocked')
    expect(attrs.grade).toBe('New in Box')
  })
})

describe('query building', () => {
  it('builds several Renewed keyword queries from product attributes', () => {
    const queries = buildCatalogQueries(extractProductAttributes(IPHONE))
    const labels = queries.map(catalogQueryLabel)
    expect(labels.some(q => /Apple/i.test(q) && /iPhone 13 Pro Max/i.test(q) && /128GB/.test(q) && /Green/.test(q) && /Unlocked/.test(q) && /Renewed/.test(q))).toBe(true)
    expect(labels.some(q => /Renewed Premium/.test(q))).toBe(true)
    expect(labels.some(q => /Apple iPhone 13 Pro Max 128GB Green Unlocked Renewed/.test(q))).toBe(true)
    expect(queries.length).toBeGreaterThanOrEqual(4)
    expect(queries.length).toBeLessThanOrEqual(8)
  })

  it('adds a UPC identifier query when a UPC is present', () => {
    const queries = buildCatalogQueries(extractProductAttributes({
      id: 'p3',
      sku: 'IPHONE-13-128-BLUE-UNLK-RW',
      description: 'Apple iPhone 13 128GB Blue Unlocked UPC 012345678905',
    }))
    expect(queries[0]).toEqual({ kind: 'identifiers', identifiers: '012345678905', identifiersType: 'UPC' })
  })

  it('deduplicates identical keyword queries', () => {
    const labels = buildCatalogQueries(extractProductAttributes(IPHONE)).map(catalogQueryLabel)
    expect(new Set(labels.map(l => l.toLowerCase())).size).toBe(labels.length)
  })
})

describe('catalog response parsing', () => {
  it('parses searchCatalogItems payloads and flags Renewed / Renewed Premium', () => {
    const candidates = parseCatalogSearchResponse(SEARCH_PAYLOAD)
    expect(candidates.map(c => c.asin)).toEqual(['B0RENEWED1', 'B0PREMIUM1', 'B0NEWPHONE'])
    expect(candidates[0].title).toContain('Renewed')
    expect(candidates[0].imageUrl).toBe('https://example.com/renewed.jpg')
    expect(candidates[0].storage).toBe('128GB')
    expect(candidates[0].carrier).toBe('Unlocked')
    expect(candidates[0].renewed).toBe(true)
    expect(candidates[1].renewedPremium).toBe(true)
    expect(candidates[2].renewed).toBe(false)
  })

  it('prefers Renewed titles and keeps Renewed Premium flagged', () => {
    const preferred = preferRenewedCandidates(parseCatalogSearchResponse(SEARCH_PAYLOAD))
    expect(preferred.every(c => c.renewed)).toBe(true)
    expect(preferred.some(c => c.renewedPremium)).toBe(true)
    expect(preferred.find(c => c.asin === 'B0NEWPHONE')).toBeUndefined()
  })

  it('detects Renewed wording', () => {
    expect(isRenewedTitle('iPhone 13 (Renewed)')).toBe(true)
    expect(isRenewedPremiumTitle('iPhone 13 Renewed Premium')).toBe(true)
    expect(isRenewedTitle('iPhone 13 Unlocked')).toBe(false)
  })

  it('returns an empty list for a missing or malformed payload', () => {
    expect(parseCatalogSearchResponse(null)).toEqual([])
    expect(parseCatalogSearchResponse({})).toEqual([])
    expect(parseCatalogSearchResponse({ items: 'nope' })).toEqual([])
  })
})

describe('LLM response parsing', () => {
  const candidates = parseCatalogSearchResponse(SEARCH_PAYLOAD).filter(c => c.renewed)
  const attrs = extractProductAttributes(IPHONE)

  it('parses fenced JSON and clamps confidence', () => {
    const parsed = parseLlmMatchResponse('```json\n{"asin":"b0renewed1","title":"x","confidence":140,"reasoning":"same phone","mismatches":["color differs"],"runnerUps":[{"asin":"B0PREMIUM1","confidence":70}]}\n```')
    expect(parsed.asin).toBe('B0RENEWED1')
    expect(parsed.confidence).toBe(100)
    expect(parsed.mismatches).toEqual(['color differs'])
    expect(parsed.runnerUps[0].asin).toBe('B0PREMIUM1')
  })

  it('binds the pick to a real candidate and fills runner-ups', () => {
    const parsed = parseLlmMatchResponse(JSON.stringify({
      asin: 'B0RENEWED1',
      title: 'ignored',
      confidence: 92,
      reasoning: 'Storage, color, and carrier match.',
      mismatches: [],
      runnerUps: [{ asin: 'B0PREMIUM1', confidence: 80, reasoning: 'Premium variant' }],
    }))
    const resolved = resolveLlmMatch(parsed, attrs, candidates)
    expect(resolved.match?.asin).toBe('B0RENEWED1')
    expect(resolved.match?.title).toContain('Renewed')
    expect(resolved.match?.confidence).toBe(92)
    expect(resolved.runnerUps[0].asin).toBe('B0PREMIUM1')
    expect(resolved.runnerUps[0].renewedPremium).toBe(true)
  })

  it('drops invented ASINs and falls back to heuristic ranking', () => {
    const parsed = parseLlmMatchResponse(JSON.stringify({
      asin: 'B0FAKEASIN',
      confidence: 99,
      reasoning: 'made up',
      mismatches: [],
      runnerUps: [],
    }))
    const resolved = resolveLlmMatch(parsed, attrs, candidates)
    expect(resolved.match?.asin).not.toBe('B0FAKEASIN')
    expect(resolved.match?.asin).toBeTruthy()
  })
})

describe('lookup orchestrator', () => {
  it('searches the catalog, asks the LLM, and returns the chosen Renewed ASIN', async () => {
    const calls: Record<string, string>[] = []
    const catalog: CatalogSearchClient = {
      async get<T>(_path: string, params?: Record<string, string>) {
        calls.push(params ?? {})
        return SEARCH_PAYLOAD as T
      },
    }
    const llm: LlmMatchClient = {
      async complete(_system, user) {
        expect(user).toContain('iPhone 13 Pro Max')
        expect(user).toContain('B0RENEWED1')
        expect(user).not.toContain('B0NEWPHONE')
        return JSON.stringify({
          asin: 'B0RENEWED1',
          title: 'Apple iPhone 13 Pro Max, 128GB, Green - Unlocked (Renewed)',
          confidence: 94,
          reasoning: 'Brand, model, storage, color, and carrier match the Renewed listing.',
          mismatches: [],
          runnerUps: [{ asin: 'B0PREMIUM1', confidence: 81, reasoning: 'Renewed Premium of the same config', mismatches: [] }],
        })
      },
    }

    const result = await lookupRenewedAsin(IPHONE, { catalog, llm, searchGapMs: 0 })
    expect(result.status).toBe('matched')
    expect(result.match?.asin).toBe('B0RENEWED1')
    expect(result.match?.confidence).toBe(94)
    expect(result.runnerUps[0]?.asin).toBe('B0PREMIUM1')
    expect(result.runnerUps[0]?.renewedPremium).toBe(true)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls[0].marketplaceIds).toBe('ATVPDKIKX0DER')
    expect(calls[0].includedData).toBe('summaries,attributes,identifiers,images')
  })

  it('returns no_match when the catalog is empty', async () => {
    const catalog: CatalogSearchClient = { async get<T>() { return { items: [] } as T } }
    const llm: LlmMatchClient = { async complete() { throw new Error('LLM should not run') } }
    const result = await lookupRenewedAsin(IPHONE, { catalog, llm, searchGapMs: 0 })
    expect(result.status).toBe('no_match')
    expect(result.match).toBeNull()
  })

  it('surfaces throttle errors from SP-API', async () => {
    const catalog: CatalogSearchClient = {
      async get() { throw new Error('SP-API throttled (429) and retry budget exhausted before deadline') },
    }
    const result = await lookupRenewedAsin(IPHONE, { catalog, llm: null, searchGapMs: 0 })
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/throttled/i)
  })

  it('falls back to heuristic matching when the LLM is not configured', async () => {
    const catalog: CatalogSearchClient = { async get<T>() { return SEARCH_PAYLOAD as T } }
    const result = await lookupRenewedAsin(IPHONE, { catalog, llm: null, searchGapMs: 0 })
    expect(result.status).toBe('matched')
    expect(result.match?.asin).toBeTruthy()
    expect(result.warning).toMatch(/AI matching is not configured/)
  })
})
