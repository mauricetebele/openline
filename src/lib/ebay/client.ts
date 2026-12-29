/**
 * eBay Sell API client — token management + order fetch (Fulfillment API).
 */
import { prisma } from '@/lib/prisma'
import { decrypt } from '@/lib/crypto'
import { ebayApiHost, ebayRefreshAccessToken } from './oauth'
import type { EbayCredential } from '@prisma/client'

export async function getActiveEbayCredential(): Promise<EbayCredential | null> {
  return prisma.ebayCredential.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } })
}

/** A valid access token, refreshing (and caching) from the stored refresh token. */
export async function getValidAccessToken(cred: EbayCredential): Promise<string> {
  if (cred.accessToken && cred.accessTokenExpiresAt && cred.accessTokenExpiresAt.getTime() - Date.now() > 60_000) {
    return cred.accessToken
  }
  if (!cred.refreshTokenEnc) throw new Error('eBay is not connected (no refresh token). Reconnect in Settings → eBay.')
  const t = await ebayRefreshAccessToken(cred, decrypt(cred.refreshTokenEnc))
  const expiresAt = new Date(Date.now() + (t.expires_in ?? 7200) * 1000)
  await prisma.ebayCredential.update({
    where: { id: cred.id },
    data: { accessToken: t.access_token, accessTokenExpiresAt: expiresAt },
  }).catch(() => {})
  return t.access_token
}

// ── Minimal Fulfillment API order shape (fields we use) ──────────────────────
export interface EbayOrder {
  orderId: string
  creationDate?: string
  lastModifiedDate?: string
  orderFulfillmentStatus?: string // NOT_STARTED | IN_PROGRESS | FULFILLED
  orderPaymentStatus?: string
  buyer?: { username?: string }
  pricingSummary?: { total?: { value?: string; currency?: string } }
  lineItems?: Array<{
    lineItemId: string
    legacyItemId?: string
    sku?: string | null
    title?: string
    quantity?: number
    lineItemCost?: { value?: string; currency?: string }
  }>
  fulfillmentStartInstructions?: Array<{
    shippingStep?: {
      shipTo?: {
        fullName?: string
        email?: string
        primaryPhone?: { phoneNumber?: string }
        contactAddress?: {
          addressLine1?: string
          addressLine2?: string
          city?: string
          stateOrProvince?: string
          postalCode?: string
          countryCode?: string
        }
      }
    }
  }>
}

/** Fetch orders created since `sinceISO`, paginating. */
export async function ebayGetOrders(cred: EbayCredential, sinceISO: string, max = 200): Promise<EbayOrder[]> {
  const token = await getValidAccessToken(cred)
  const host = ebayApiHost(cred.environment)
  const filter = `creationdate:[${sinceISO}..]`
  const out: EbayOrder[] = []
  let offset = 0
  const limit = 50
  while (out.length < max) {
    const url = `${host}/sell/fulfillment/v1/order?filter=${encodeURIComponent(filter)}&limit=${limit}&offset=${offset}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`eBay getOrders failed (${res.status}): ${body.slice(0, 300)}`)
    }
    const d = await res.json() as { orders?: EbayOrder[]; total?: number; next?: string }
    const batch = d.orders ?? []
    out.push(...batch)
    if (batch.length < limit || !d.next) break
    offset += limit
  }
  return out
}
