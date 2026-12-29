/** Shared types for the Renewed ASIN Lookup tool. */

export const RENEWED_ASIN_MARKETPLACE_ID = 'ATVPDKIKX0DER'
export const RENEWED_ASIN_BATCH_CAP = 25
export const RENEWED_ASIN_INCLUDED_DATA = 'summaries,attributes,identifiers,images'

export type CatalogQuery =
  | { kind: 'keywords'; keywords: string }
  | { kind: 'identifiers'; identifiers: string; identifiersType: 'UPC' | 'EAN' | 'GTIN' }

export interface InternalProductAttrs {
  productId: string
  sku: string
  description: string
  brand: string | null
  model: string | null
  storage: string | null
  ram: string | null
  color: string | null
  carrier: string | null
  grade: string | null
  upc: string | null
}

export interface CatalogCandidate {
  asin: string
  title: string
  brand: string | null
  color: string | null
  storage: string | null
  carrier: string | null
  imageUrl: string | null
  identifiers: { type: string; value: string }[]
  renewed: boolean
  renewedPremium: boolean
}

export interface AsinMatchPick {
  asin: string
  title: string
  confidence: number
  reasoning: string
  mismatches: string[]
  renewedPremium: boolean
  imageUrl: string | null
}

export interface RenewedAsinLookupResult {
  productId: string
  sku: string
  description: string
  attributes: InternalProductAttrs
  status: 'matched' | 'no_match' | 'error'
  match: AsinMatchPick | null
  runnerUps: AsinMatchPick[]
  queries: string[]
  candidateCount: number
  error: string | null
  warning: string | null
}

export interface CatalogSearchClient {
  get<T>(path: string, params?: Record<string, string>): Promise<T>
}

export interface LlmMatchClient {
  complete(system: string, user: string): Promise<string>
}
