/**
 * SP-API searchCatalogItems helper for Renewed ASIN lookup.
 * Uses the shared SpApiClient (LWA refresh + 429/503 backoff).
 */
import {
  RENEWED_ASIN_INCLUDED_DATA,
  RENEWED_ASIN_MARKETPLACE_ID,
  type CatalogQuery,
  type CatalogSearchClient,
} from './types'
import { parseCatalogSearchResponse } from './parse-catalog'
import type { CatalogCandidate } from './types'

const PAGE_SIZE = '20'
/** Catalog Items search is ~2 req/s; stay under that between queries. */
export const CATALOG_SEARCH_GAP_MS = 550

export function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

export function isThrottleError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /throttl/i.test(msg) || /\b429\b/.test(msg) || /\b503\b/.test(msg)
}

export function isMissingCredentialsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /AMAZON_CLIENT_ID|AMAZON_CLIENT_SECRET|refreshToken|No Amazon account|LWA token/i.test(msg)
}

export async function searchCatalogItems(
  client: CatalogSearchClient,
  query: CatalogQuery,
  marketplaceId = RENEWED_ASIN_MARKETPLACE_ID,
): Promise<CatalogCandidate[]> {
  const params: Record<string, string> = {
    marketplaceIds: marketplaceId,
    includedData: RENEWED_ASIN_INCLUDED_DATA,
    pageSize: PAGE_SIZE,
  }
  if (query.kind === 'keywords') params.keywords = query.keywords
  else {
    params.identifiers = query.identifiers
    params.identifiersType = query.identifiersType
  }

  const payload = await client.get<unknown>('/catalog/2022-04-01/items', params)
  return parseCatalogSearchResponse(payload, marketplaceId)
}
