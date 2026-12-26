/**
 * POST /api/orders/enrich-shipstation
 * Body: { accountId: string, orderIds?: string[] }
 *
 * Bulk-fetches recent ShipStation orders and matches them to local orders
 * (Amazon + BackMarket) by orderNumber → amazonOrderId. Updates:
 *  1) ssOrderId — drives the yellow-row "not synced" tint
 *  2) Shipping address — Amazon masks addresses on unshipped MFN orders;
 *     ShipStation has the real address
 *
 * When orderIds is provided, only those orders are checked and per-order
 * progress is streamed: { phase: "progress", done: N, total: M }
 *
 * Streams progress events as newline-delimited JSON so the UI can show
 * real-time status.
 */
import { NextRequest } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { decrypt } from '@/lib/crypto'
import { normalizeStateProvince } from '@/lib/geo/us-states'
import { ShipStationClient } from '@/lib/shipstation/client'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function POST(req: NextRequest) {
  const encoder = new TextEncoder()
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()

  function send(data: Record<string, unknown>) {
    writer.write(encoder.encode(JSON.stringify(data) + '\n'))
  }

  ;(async () => {
    try {
      const user = await getAuthUser()
      if (!user) { send({ phase: 'error', error: 'Unauthorized' }); writer.close(); return }

      const { accountId, orderIds } = await req.json()
      if (!accountId) { send({ phase: 'error', error: 'Missing accountId' }); writer.close(); return }
      const scopedIds: string[] | undefined = Array.isArray(orderIds) && orderIds.length > 0 ? orderIds : undefined

      // Load active ShipStation credentials
      const ssAccount = await prisma.shipStationAccount.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
        select: { apiKeyEnc: true, apiSecretEnc: true },
      })
      if (!ssAccount) {
        send({ phase: 'done', enriched: 0, addresses: 0, total: 0, checked: 0 })
        writer.close()
        return
      }

      const ssClient = new ShipStationClient(
        decrypt(ssAccount.apiKeyEnc),
        ssAccount.apiSecretEnc ? decrypt(ssAccount.apiSecretEnc) : '',
      )

      // Phase 1: Find local orders to check
      // Only enrich MFN orders — FBA/AFN orders are fulfilled by Amazon and
      // don't exist in ShipStation, so trying to match them just wastes time.
      const allLocalOrders = await prisma.order.findMany({
        where: {
          accountId,
          orderSource: { in: ['amazon', 'backmarket'] },
          fulfillmentChannel: { not: 'AFN' },
          ...(scopedIds ? { id: { in: scopedIds } } : {
            // Amazon masks name/street on unshipped MFN orders — those come back
            // null even though city/postal/ssOrderId are set. Treat a missing
            // name OR street as "needs address" too, so the real buyer address
            // gets pulled from ShipStation in bulk (not just via a manual resync).
            OR: [
              { shipToPostal: null },
              { shipToCity: null },
              { ssOrderId: null },
              { shipToName: null },
              { shipToAddress1: null },
            ],
          }),
        },
        select: { id: true, amazonOrderId: true, shipToPostal: true, shipToCity: true, ssOrderId: true, shipToName: true, shipToAddress1: true },
      })

      // An order still needs enrichment if it's missing its ShipStation id OR any
      // core address part (postal/city) OR the buyer name/street (masked MFN).
      const needsAddress = (o: { shipToPostal: string | null; shipToCity: string | null; shipToName: string | null; shipToAddress1: string | null }) =>
        !o.shipToPostal || !o.shipToCity || !o.shipToName || !o.shipToAddress1
      const localOrders = allLocalOrders.filter(o => needsAddress(o) || !o.ssOrderId)
      const total = localOrders.length

      if (total === 0) {
        send({ phase: 'done', enriched: 0, addresses: 0, total: 0, checked: 0 })
        writer.close()
        return
      }

      // Split: orders that only need ssOrderId vs orders that also need address
      const onlyNeedSsId = localOrders.filter(o => !needsAddress(o) && !o.ssOrderId)
      const needAddress  = localOrders.filter(o => needsAddress(o))

      const updates: { id: string; data: Record<string, unknown> }[] = []
      let done = 0

      // Fast path: orders with address already — quick individual SS lookup
      if (onlyNeedSsId.length > 0) {
        send({ phase: 'progress', done, total })
        for (const o of onlyNeedSsId) {
          try {
            const ssOrder = await ssClient.findOrderByNumber(o.amazonOrderId)
            if (ssOrder) updates.push({ id: o.id, data: { ssOrderId: ssOrder.orderId } })
          } catch { /* skip */ }
          done++
          send({ phase: 'progress', done, total })
        }
      }

      // Full path: orders needing address — bulk fetch from ShipStation
      if (needAddress.length > 0) {
        send({ phase: 'fetching' })
        const modifyDateStart = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString()
        const ssOrders = await ssClient.listOrders({ modifyDateStart })
        const ssMap = new Map(ssOrders.map(o => [o.orderNumber, o]))
        send({ phase: 'fetched', total: ssOrders.length })

        const unmatchedOrders: typeof localOrders = []

        for (const o of needAddress) {
          const ssOrder = ssMap.get(o.amazonOrderId)
          if (!ssOrder) { unmatchedOrders.push(o); done++; send({ phase: 'progress', done, total }); continue }

          const data: Record<string, unknown> = {}
          if (!o.ssOrderId) data.ssOrderId = ssOrder.orderId
          if (ssOrder.shipTo) {
            const st = ssOrder.shipTo
            data.shipToName     = st.name       || null
            data.shipToAddress1 = st.street1    || null
            data.shipToAddress2 = st.street2    || null
            data.shipToCity     = st.city       || null
            data.shipToState    = normalizeStateProvince(st.state) || null
            data.shipToPostal   = st.postalCode || null
            data.shipToCountry  = st.country    || null
            data.shipToPhone    = st.phone      || null
          }
          updates.push({ id: o.id, data })
          done++
          send({ phase: 'progress', done, total })
        }

        // Individual lookup for orders not found in bulk list
        if (unmatchedOrders.length > 0) {
          if (!scopedIds) send({ phase: 'individual-lookup', remaining: unmatchedOrders.length })
          for (const o of unmatchedOrders) {
            try {
              const ssOrder = await ssClient.findOrderByNumber(o.amazonOrderId)
              if (!ssOrder) continue

              const data: Record<string, unknown> = { ssOrderId: ssOrder.orderId }
              if (ssOrder.shipTo) {
                const st = ssOrder.shipTo
                data.shipToName     = st.name       || null
                data.shipToAddress1 = st.street1    || null
                data.shipToAddress2 = st.street2    || null
                data.shipToCity     = st.city       || null
                data.shipToState    = normalizeStateProvince(st.state) || null
                data.shipToPostal   = st.postalCode || null
                data.shipToCountry  = st.country    || null
                data.shipToPhone    = st.phone      || null
              }
              updates.push({ id: o.id, data })
            } catch { /* skip */ }
          }
        }
      }

      // Phase 3: Execute in batches of 50 with progress
      if (updates.length > 0) {
        const BATCH_SIZE = 50
        let done = 0
        for (let b = 0; b < updates.length; b += BATCH_SIZE) {
          const batch = updates.slice(b, b + BATCH_SIZE)
          await prisma.$transaction(
            batch.map(u => prisma.order.update({ where: { id: u.id }, data: u.data })),
          )
          done += batch.length
          send({ phase: 'updating', done, of: updates.length })
        }
      }

      const addrCount = updates.filter(u => 'shipToCity' in u.data).length
      const ssIdCount = updates.filter(u => 'ssOrderId' in u.data).length

      send({
        phase: 'done',
        enriched: ssIdCount,
        addresses: addrCount,
        total: localOrders.length,
        checked: localOrders.length,
      })
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[enrich-shipstation]', message)
      send({ phase: 'error', error: message })
    } finally {
      writer.close()
    }
  })()

  return new Response(stream.readable, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
}
