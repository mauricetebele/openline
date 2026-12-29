/**
 * Sync eBay orders (Fulfillment API) into the Order table as orderSource 'ebay'.
 * Mirrors the BackMarket sync: the external order id → amazonOrderId (reused as
 * the generic marketplace order id), olmNumber assigned on first insert, orders
 * attached to the selected store account (accountId). eBay gives the real buyer
 * address, so no ShipStation enrichment is needed.
 */
import { prisma } from '@/lib/prisma'
import { normalizeStateProvince } from '@/lib/geo/us-states'
import { getActiveEbayCredential, ebayGetOrders } from './client'

function mapStatus(s?: string): string {
  return s === 'FULFILLED' ? 'Shipped' : 'Unshipped'
}

export async function syncEbayOrders(accountId: string, opts?: { sinceDays?: number }): Promise<{ found: number; upserted: number }> {
  const cred = await getActiveEbayCredential()
  if (!cred) throw new Error('eBay is not connected')

  const sinceISO = new Date(Date.now() - (opts?.sinceDays ?? 30) * 86_400_000).toISOString()
  const orders = await ebayGetOrders(cred, sinceISO)
  if (orders.length === 0) return { found: 0, upserted: 0 }

  const nextOlm = async () => ((await prisma.order.aggregate({ _max: { olmNumber: true } }))._max.olmNumber ?? 999) + 1
  const existing = new Set(
    (await prisma.order.findMany({ where: { accountId, orderSource: 'ebay' }, select: { amazonOrderId: true } })).map(e => e.amazonOrderId),
  )

  let upserted = 0
  for (const o of orders) {
    const ship = o.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo
    const addr = ship?.contactAddress
    const isNew = !existing.has(o.orderId)
    const qty = (o.lineItems ?? []).reduce((s, l) => s + (l.quantity ?? 1), 0)

    const record = await (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await prisma.order.upsert({
            where: { accountId_amazonOrderId_orderSource: { accountId, amazonOrderId: o.orderId, orderSource: 'ebay' } },
            create: {
              accountId,
              amazonOrderId: o.orderId,
              olmNumber: isNew ? await nextOlm() : undefined,
              orderSource: 'ebay',
              orderStatus: mapStatus(o.orderFulfillmentStatus),
              workflowStatus: 'PENDING',
              purchaseDate: new Date(o.creationDate ?? Date.now()),
              lastUpdateDate: new Date(o.lastModifiedDate ?? Date.now()),
              orderTotal: o.pricingSummary?.total?.value ? parseFloat(o.pricingSummary.total.value) : null,
              currency: o.pricingSummary?.total?.currency ?? 'USD',
              fulfillmentChannel: 'EBAY',
              numberOfItemsUnshipped: qty,
              shipToName: ship?.fullName ?? null,
              shipToAddress1: addr?.addressLine1 ?? null,
              shipToAddress2: addr?.addressLine2 ?? null,
              shipToCity: addr?.city ?? null,
              shipToState: normalizeStateProvince(addr?.stateOrProvince),
              shipToPostal: addr?.postalCode ?? null,
              shipToCountry: addr?.countryCode ?? null,
              shipToPhone: ship?.primaryPhone?.phoneNumber ?? null,
              isPrime: false,
              lastSyncedAt: new Date(),
            },
            update: {
              orderStatus: mapStatus(o.orderFulfillmentStatus),
              lastUpdateDate: new Date(o.lastModifiedDate ?? Date.now()),
              numberOfItemsUnshipped: qty,
              lastSyncedAt: new Date(),
              ...(addr && addr.stateOrProvince && addr.postalCode ? {
                shipToName: ship?.fullName ?? null,
                shipToAddress1: addr.addressLine1 ?? null,
                shipToAddress2: addr.addressLine2 ?? null,
                shipToCity: addr.city ?? null,
                shipToState: normalizeStateProvince(addr.stateOrProvince),
                shipToPostal: addr.postalCode ?? null,
                shipToCountry: addr.countryCode ?? null,
                shipToPhone: ship?.primaryPhone?.phoneNumber ?? null,
              } : {}),
            },
          })
        } catch (err) {
          if (err instanceof Error && err.message.includes('olmNumber') && attempt < 2) continue
          throw err
        }
      }
      throw new Error('unreachable')
    })()

    for (const line of o.lineItems ?? []) {
      if (!line.lineItemId) continue
      await prisma.orderItem.upsert({
        where: { orderId_orderItemId: { orderId: record!.id, orderItemId: line.lineItemId } },
        create: {
          orderId: record!.id,
          orderItemId: line.lineItemId,
          sellerSku: line.sku ?? null,
          asin: line.legacyItemId ?? null,
          title: line.title ?? null,
          quantityOrdered: line.quantity ?? 1,
          quantityShipped: 0,
          itemPrice: line.lineItemCost?.value ? parseFloat(line.lineItemCost.value) : null,
        },
        update: { sellerSku: line.sku ?? null, title: line.title ?? null, quantityOrdered: line.quantity ?? 1 },
      })
    }
    upserted++
  }
  return { found: orders.length, upserted }
}
