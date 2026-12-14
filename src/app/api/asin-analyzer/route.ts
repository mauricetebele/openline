/**
 * GET /api/asin-analyzer?asin=<ASIN>&accountId=<id>&conditions=New,Used,...
 *
 * Live competitive-offer lookup for ONE ASIN across every seller, using the
 * SP-API Product Pricing v0 getItemOffers endpoint (same call the competitive
 * pricing sync uses) — one request per Amazon ItemCondition. Returns each
 * seller's landed price, sub-condition, fulfillment (FBA/FBM), Prime, Buy Box
 * status, and seller feedback, plus a per-condition summary.
 *
 * NOTE: Amazon's API does NOT expose per-seller units-in-stock (competitor
 * inventory is private), so quantity-remaining is not returned — the closest
 * available signal is the number of offers per condition/fulfillment.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { SpApiClient } from '@/lib/amazon/sp-api'
import { resolveSellerNames } from '@/lib/amazon/seller-name'
import { getStockProbeConfig, probeAsinStock } from '@/lib/amazon/stock-probe'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const ALL_CONDITIONS = ['New', 'Used', 'Refurbished', 'Collectible'] as const
const DELAY_MS = 2_100 // 0.5 req/s rate limit
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

interface MoneyType { Amount?: number; CurrencyCode?: string }
interface OfferV0 {
  SellerId?: string
  MyOffer?: boolean
  IsFulfilledByAmazon?: boolean
  ListingPrice?: MoneyType
  Shipping?: MoneyType
  LandedPrice?: MoneyType
  PrimeInformation?: { IsPrime?: boolean }
  IsBuyBoxWinner?: boolean
  SubCondition?: string
  ShipsFrom?: { Country?: string; State?: string }
  SellerFeedbackRating?: { SellerPositiveFeedbackRating?: number; FeedbackCount?: number }
}
interface GetItemOffersResponse {
  payload?: {
    ASIN?: string
    status?: string
    ItemCondition?: string
    Summary?: { TotalOfferCount?: number; NumberOfOffers?: { condition?: string; fulfillmentChannel?: string; OfferCount?: number }[] }
    Offers?: OfferV0[]
  }
}

/** Extract a 10-char ASIN from a raw value or an Amazon URL. */
function parseAsin(raw: string): string | null {
  const v = raw.trim()
  const m = v.match(/\/(?:dp|gp\/product|gp\/aw\/d|product)\/([A-Z0-9]{10})/i) || v.match(/\b([A-Z0-9]{10})\b/)
  const asin = (m?.[1] ?? v).toUpperCase()
  return /^[A-Z0-9]{10}$/.test(asin) ? asin : null
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const sp = req.nextUrl.searchParams
  const asin = parseAsin(sp.get('asin') ?? '')
  if (!asin) return NextResponse.json({ error: 'A valid 10-character ASIN is required' }, { status: 400 })

  const accountId = sp.get('accountId') ?? ''
  const account = accountId
    ? await prisma.amazonAccount.findUnique({ where: { id: accountId } })
    : await prisma.amazonAccount.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } })
  if (!account) return NextResponse.json({ error: 'No Amazon account found' }, { status: 404 })

  const requested = (sp.get('conditions') ?? 'New,Used')
    .split(',').map(s => s.trim()).filter(c => (ALL_CONDITIONS as readonly string[]).includes(c))
  const conditions = requested.length ? requested : ['New', 'Used']

  const client = new SpApiClient(account.id)
  const conditionResults: {
    itemCondition: string
    totalOfferCount: number | null
    offers: ReturnType<typeof mapOffer>[]
  }[] = []
  const errors: string[] = []
  const allSellerIds = new Set<string>()

  function mapOffer(o: OfferV0, itemCondition: string) {
    const listingPrice = o.ListingPrice?.Amount ?? 0
    const shippingPrice = o.Shipping?.Amount ?? 0
    const landedPrice = o.LandedPrice?.Amount ?? listingPrice + shippingPrice
    const sellerId = o.SellerId ?? 'unknown'
    return {
      sellerId,
      sellerName: null as string | null,
      isMyOffer: o.MyOffer === true || sellerId === account!.sellerId,
      itemCondition,
      subCondition: o.SubCondition ?? null,
      fulfillment: o.IsFulfilledByAmazon ? 'FBA' : 'FBM',
      listingPrice, shippingPrice, landedPrice,
      isPrime: o.PrimeInformation?.IsPrime ?? false,
      isBuyBoxWinner: o.IsBuyBoxWinner ?? false,
      shipsFrom: o.ShipsFrom?.State || o.ShipsFrom?.Country || null,
      feedbackRating: o.SellerFeedbackRating?.SellerPositiveFeedbackRating ?? null,
      feedbackCount: o.SellerFeedbackRating?.FeedbackCount ?? null,
      unitsLeft: null as number | null,
    }
  }

  for (let i = 0; i < conditions.length; i++) {
    const itemCondition = conditions[i]
    try {
      const resp = await client.get<GetItemOffersResponse>(
        `/products/pricing/v0/items/${asin}/offers`,
        { MarketplaceId: account.marketplaceId, ItemCondition: itemCondition, CustomerType: 'Consumer' },
      )
      const payload = resp?.payload
      if (!payload || payload.status === 'Failed') { continue }
      const offers = (payload.Offers ?? [])
        .map(o => mapOffer(o, itemCondition))
        .sort((a, b) => a.landedPrice - b.landedPrice)
      offers.forEach(o => { if (o.sellerId !== 'unknown') allSellerIds.add(o.sellerId) })
      conditionResults.push({
        itemCondition,
        totalOfferCount: payload.Summary?.TotalOfferCount ?? offers.length,
        offers,
      })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('403')) {
        return NextResponse.json({
          error: 'Amazon returned 403 — the SP-API app is missing the "Product Pricing" role for this account. Add it in Seller Central → Develop Apps, then re-authorize.',
        }, { status: 403 })
      }
      errors.push(`${itemCondition}: ${msg}`)
    }
    if (i < conditions.length - 1) await sleep(DELAY_MS)
  }

  // Resolve seller display names (cached in sellerProfile).
  let names = new Map<string, string | null>()
  if (allSellerIds.size > 0) {
    try { names = await resolveSellerNames(Array.from(allSellerIds), account.marketplaceId) } catch { /* best-effort */ }
  }
  for (const c of conditionResults) {
    for (const o of c.offers) o.sellerName = names.get(o.sellerId) ?? null
  }

  // Opt-in best-effort stock probe (reads Amazon's public "Only N left" signal;
  // see src/lib/amazon/stock-probe.ts). Only runs when requested AND configured.
  let stockProbe: { attempted: boolean; configured: boolean; matched: number; note?: string } = {
    attempted: false, configured: !!getStockProbeConfig(), matched: 0,
  }
  if (sp.get('probeStock') === '1') {
    const cfg = getStockProbeConfig()
    stockProbe = { attempted: true, configured: !!cfg, matched: 0 }
    if (cfg) {
      try {
        const probed = await probeAsinStock(asin, cfg)
        const bySeller = new Map<string, number>()
        for (const p of probed) if (p.sellerId && p.unitsLeft != null) bySeller.set(p.sellerId, p.unitsLeft)
        for (const c of conditionResults) for (const o of c.offers) {
          const u = bySeller.get(o.sellerId)
          if (u != null) { o.unitsLeft = u; stockProbe.matched++ }
        }
        if (stockProbe.matched === 0) stockProbe.note = 'No stock signal returned (Amazon blocked the request, showed no low-stock message, or its markup changed).'
      } catch {
        stockProbe.note = 'Stock probe failed.'
      }
    } else {
      stockProbe.note = 'Stock probe not configured — set AMAZON_SCRAPE_COOKIE (+ proxy) in the environment.'
    }
  }

  const totalOffers = conditionResults.reduce((s, c) => s + c.offers.length, 0)
  return NextResponse.json({
    asin,
    account: { id: account.id, name: account.marketplaceName ?? account.sellerId, marketplaceId: account.marketplaceId },
    conditions: conditionResults,
    totalOffers,
    errors,
    stockProbe,
    fetchedAt: new Date().toISOString(),
  })
}
