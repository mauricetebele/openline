/**
 * Per-product Renewed ASIN lookup: build queries, search the Amazon catalog,
 * prefer Renewed titles, then ask the existing LLM integration to pick a match.
 */
import { extractProductAttributes } from './attributes'
import { buildCatalogQueries, catalogQueryLabel } from './queries'
import { CATALOG_SEARCH_GAP_MS, isThrottleError, searchCatalogItems, sleep } from './catalog'
import { mergeCandidates, preferRenewedCandidates } from './parse-catalog'
import { buildMatchPrompt } from './llm'
import { heuristicMatch, parseLlmMatchResponse, resolveLlmMatch } from './parse-llm'
import type {
  CatalogCandidate,
  CatalogSearchClient,
  InternalProductAttrs,
  LlmMatchClient,
  RenewedAsinLookupResult,
} from './types'

export interface LookupDeps {
  catalog: CatalogSearchClient
  llm: LlmMatchClient | null
  marketplaceId?: string
  searchGapMs?: number
}

function emptyResult(
  product: { id: string; sku: string; description: string },
  attributes: InternalProductAttrs,
  queries: string[],
  extra: Partial<RenewedAsinLookupResult>,
): RenewedAsinLookupResult {
  return {
    productId: product.id,
    sku: product.sku,
    description: product.description,
    attributes,
    status: 'no_match',
    match: null,
    runnerUps: [],
    queries,
    candidateCount: 0,
    error: null,
    warning: null,
    ...extra,
  }
}

export async function lookupRenewedAsin(
  product: { id: string; sku: string; description: string },
  deps: LookupDeps,
): Promise<RenewedAsinLookupResult> {
  const attributes = extractProductAttributes(product)
  const queries = buildCatalogQueries(attributes)
  const labels = queries.map(catalogQueryLabel)

  if (queries.length === 0) {
    return emptyResult(product, attributes, labels, {
      status: 'no_match',
      error: 'Could not build a catalog query from this product\'s SKU and description.',
    })
  }

  const groups: CatalogCandidate[][] = []
  const gap = deps.searchGapMs ?? CATALOG_SEARCH_GAP_MS
  try {
    for (let i = 0; i < queries.length; i++) {
      if (i > 0 && gap > 0) await sleep(gap)
      const hits = await searchCatalogItems(deps.catalog, queries[i], deps.marketplaceId)
      groups.push(hits)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const friendly = isThrottleError(err)
      ? 'Amazon catalog search is throttled. Wait a moment and try again.'
      : message
    return emptyResult(product, attributes, labels, { status: 'error', error: friendly })
  }

  const merged = mergeCandidates(groups)
  const preferred = preferRenewedCandidates(merged)
  if (preferred.length === 0) {
    return emptyResult(product, attributes, labels, {
      status: 'no_match',
      candidateCount: 0,
      error: null,
    })
  }

  let warning: string | null = null
  if (!preferred.some(c => c.renewed)) {
    warning = 'No catalog titles contained "Renewed". Showing the closest catalog hits.'
  }

  if (deps.llm) {
    try {
      const prompt = buildMatchPrompt(attributes, preferred)
      const raw = await deps.llm.complete(prompt.system, prompt.user)
      const parsed = parseLlmMatchResponse(raw)
      const resolved = resolveLlmMatch(parsed, attributes, preferred)
      if (!resolved.match) {
        return emptyResult(product, attributes, labels, {
          status: 'no_match',
          candidateCount: preferred.length,
          warning,
        })
      }
      return {
        productId: product.id,
        sku: product.sku,
        description: product.description,
        attributes,
        status: 'matched',
        match: resolved.match,
        runnerUps: resolved.runnerUps,
        queries: labels,
        candidateCount: preferred.length,
        error: null,
        warning,
      }
    } catch (err) {
      warning = [warning, `AI matching failed (${err instanceof Error ? err.message : String(err)}). Used attribute overlap instead.`]
        .filter(Boolean)
        .join(' ')
    }
  } else {
    warning = [warning, 'AI matching is not configured — add an Anthropic API key in Settings. Ranked by attribute overlap.']
      .filter(Boolean)
      .join(' ')
  }

  const fallback = heuristicMatch(attributes, preferred)
  if (!fallback.match) {
    return emptyResult(product, attributes, labels, {
      status: 'no_match',
      candidateCount: preferred.length,
      warning,
    })
  }
  return {
    productId: product.id,
    sku: product.sku,
    description: product.description,
    attributes,
    status: 'matched',
    match: fallback.match,
    runnerUps: fallback.runnerUps,
    queries: labels,
    candidateCount: preferred.length,
    error: null,
    warning,
  }
}
