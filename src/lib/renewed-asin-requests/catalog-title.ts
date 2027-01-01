/**
 * Prefill a Reference ASIN title from listings we already store, then SP-API
 * Catalog Items. Returns null when neither source has a title so the form
 * can fall back to a manual paste.
 */
import { prisma } from '@/lib/prisma'
import { SpApiClient } from '@/lib/amazon/sp-api'
import { RENEWED_ASIN_MARKETPLACE_ID } from '@/lib/renewed-asin/types'

export interface CatalogTitleLookup {
  asin: string
  title: string | null
  source: 'listing' | 'catalog' | null
}

export async function lookupReferenceTitle(asin: string): Promise<CatalogTitleLookup> {
  const listing = await prisma.sellerListing.findFirst({
    where: { asin, productTitle: { not: null } },
    select: { productTitle: true },
    orderBy: { lastSyncedAt: 'desc' },
  })
  const listingTitle = listing?.productTitle?.trim()
  if (listingTitle) return { asin, title: listingTitle, source: 'listing' }

  if (!process.env.AMAZON_CLIENT_ID || !process.env.AMAZON_CLIENT_SECRET) {
    return { asin, title: null, source: null }
  }

  const account = await prisma.amazonAccount.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
  })
  if (!account) return { asin, title: null, source: null }

  try {
    const client = new SpApiClient(account.id)
    const item = await client.get<{ summaries?: { marketplaceId?: string; itemName?: string }[] }>(
      `/catalog/2022-04-01/items/${asin}`,
      { marketplaceIds: account.marketplaceId || RENEWED_ASIN_MARKETPLACE_ID, includedData: 'summaries' },
    )
    const title = (
      item.summaries?.find(s => s.marketplaceId === (account.marketplaceId || RENEWED_ASIN_MARKETPLACE_ID))
      ?? item.summaries?.[0]
    )?.itemName?.trim()
    if (title) return { asin, title, source: 'catalog' }
  } catch (err) {
    console.error('[renewed-asin-requests] catalog title lookup failed:', err instanceof Error ? err.message : err)
  }

  return { asin, title: null, source: null }
}
