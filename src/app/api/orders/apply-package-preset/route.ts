/**
 * POST /api/orders/apply-package-preset
 * Body: { presetId: string, orderIds: string[], accountId: string }
 *
 * Rate-shops using a PackagePreset (no carrier specified) — fetches rates from
 * Amazon Buy Shipping (V2) and picks the cheapest available option.
 *
 * Streams SSE events as each order is rated:
 *   { type: 'rate',  orderId, amazonOrderId, olmNumber, rateAmount, rateCarrier, rateService, rateId, error }
 *   { type: 'done',  applied, total, errors: [...] }
 *   { type: 'error', error }   — fatal setup error
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdmin } from '@/lib/auth-helpers'
import { decrypt } from '@/lib/crypto'
import { normalizeStateProvince } from '@/lib/geo/us-states'
import { ShipStationClient, V2RatesRequest, SSRatesPayload } from '@/lib/shipstation/client'
import { clampShipDate } from '@/lib/ship-date'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  presetId:  z.string().min(1),
  orderIds:  z.array(z.string().min(1)).min(1),
  accountId: z.string().min(1),
  shipDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)) }

const UNIT_SINGULAR: Record<string, string> = {
  ounces: 'ounce', pounds: 'pound', grams: 'gram', kilograms: 'kilogram',
  inches: 'inch', centimeters: 'centimeter',
}
function singularUnit(s: string): string {
  return UNIT_SINGULAR[s] ?? s.replace(/s$/, '')
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const adminErr = requireAdmin(user)
  if (adminErr) return adminErr

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
  }

  const { presetId, orderIds, accountId } = parsed.data
  // Clamp a stale (overnight) ship date to today → avoids "Invalid Ship Date".
  const shipDate = clampShipDate(parsed.data.shipDate)

  const preset = await prisma.packagePreset.findUnique({ where: { id: presetId } })
  if (!preset) return NextResponse.json({ error: 'Package preset not found' }, { status: 404 })

  const orders = await prisma.order.findMany({
    where: { id: { in: orderIds }, accountId },
    include: { items: true },
  })
  if (orders.length === 0) return NextResponse.json({ error: 'No matching orders found' }, { status: 404 })

  const ssAccount = await prisma.shipStationAccount.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { apiKeyEnc: true, apiSecretEnc: true, v2ApiKeyEnc: true, amazonCarrierId: true },
  })
  if (!ssAccount) return NextResponse.json({ error: 'No ShipStation account connected' }, { status: 404 })

  const v2ApiKey = ssAccount.v2ApiKeyEnc ? decrypt(ssAccount.v2ApiKeyEnc) : null
  const client = new ShipStationClient(
    decrypt(ssAccount.apiKeyEnc),
    ssAccount.apiSecretEnc ? decrypt(ssAccount.apiSecretEnc) : '',
    v2ApiKey,
  )

  let warehouses
  try {
    warehouses = client.hasV1Auth
      ? await client.getWarehouses()
      : await client.getV2Warehouses()
  } catch (err) {
    return NextResponse.json({
      error: `Failed to load ShipStation warehouses: ${err instanceof Error ? err.message : String(err)}`,
    }, { status: 502 })
  }

  const warehouse = warehouses.find(w => w.isDefault) ?? warehouses[0]
  if (!warehouse) return NextResponse.json({ error: 'No warehouses configured in ShipStation' }, { status: 400 })

  const from           = warehouse.originAddress
  const fromPostalCode = from.postalCode.split('-')[0].trim()
  const ssWarehouseId  = `se-${warehouse.warehouseId}`
  const wtUnit         = singularUnit(preset.weightUnit) as 'ounce' | 'pound' | 'gram' | 'kilogram'
  const dimUnit        = singularUnit(preset.dimUnit)    as 'inch'  | 'centimeter'

  console.log('[apply-package-preset] warehouse=%s fromPostal=%s orders=%d preset=%s',
    warehouse.warehouseName, fromPostalCode, orders.length, preset.name)

  const amazonV2CarrierId = ssAccount.amazonCarrierId ?? null
  console.log('[apply-package-preset] amazonV2CarrierId=%s', amazonV2CarrierId)

  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      function send(data: object) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
      }

      let applied = 0
      const errors: { orderId: string; amazonOrderId: string; error: string }[] = []

      try {
        for (let i = 0; i < orders.length; i++) {
          const order = orders[i]

          try {
            // Reject orders Amazon has already marked as shipped
            if (order.orderStatus === 'Shipped') {
              throw new Error('Order is already marked as Shipped on Amazon')
            }

            // ── Resolve ship-to address ────────────────────────────────────────
            let toName       = order.shipToName     ?? undefined
            let toAddress1   = order.shipToAddress1 ?? ''
            let toAddress2   = order.shipToAddress2 ?? undefined
            let toCity       = order.shipToCity     ?? ''
            let toState      = normalizeStateProvince(order.shipToState)
            let toCountry    = order.shipToCountry  ?? 'US'
            let toPhone      = order.shipToPhone    ?? undefined
            let toPostalCode = (order.shipToPostal  ?? '').split('-')[0].trim()

            if (!toPostalCode || !toCity) {
              try {
                const ssOrder = await client.findOrderByNumber(order.amazonOrderId)
                if (ssOrder?.shipTo) {
                  const st = ssOrder.shipTo
                  toPostalCode = st.postalCode.split('-')[0].trim()
                  toCity       = st.city
                  toState      = normalizeStateProvince(st.state)
                  toCountry    = st.country || 'US'
                  toName       = st.name    || undefined
                  toAddress1   = st.street1
                  toAddress2   = st.street2 ?? undefined
                  toPhone      = st.phone   ?? undefined
                  await prisma.order.update({
                    where: { id: order.id },
                    data: {
                      shipToName:     toName     || null,
                      shipToAddress1: toAddress1 || null,
                      shipToAddress2: toAddress2 || null,
                      shipToCity:     toCity     || null,
                      shipToState:    toState    || null,
                      shipToPostal:   st.postalCode || null,
                      shipToCountry:  toCountry  || null,
                      shipToPhone:    toPhone    || null,
                    },
                  })
                }
              } catch (addrErr) {
                console.warn('[apply-package-preset] order=%s address lookup failed: %s',
                  order.amazonOrderId, addrErr instanceof Error ? addrErr.message : String(addrErr))
              }
            }

            // ── Fetch shipping rates ─────────────────────────────────────────
            let rateAmount:  number
            let rateCarrier: string
            let rateService: string
            let rateId:      string | undefined

            const orderIsAmazon = order.orderSource !== 'backmarket'

            if (orderIsAmazon) {
              // ── Amazon Buy Shipping (V2) ────────────────────────────────────
              if (!amazonV2CarrierId) {
                throw new Error('Amazon carrier ID not configured — go to ShipStation Settings')
              }

              const v2Payload: V2RatesRequest = {
                rate_options: { carrier_ids: [amazonV2CarrierId] },
                shipment: {
                  ...(shipDate ? { ship_date: `${shipDate}` } : {}),
                  warehouse_id: ssWarehouseId,
                  ship_to: {
                    name:                          toName,
                    phone:                         toPhone || '555-555-5555',
                    address_line1:                 toAddress1,
                    address_line2:                 toAddress2,
                    city_locality:                 toCity,
                    state_province:                toState,
                    postal_code:                   toPostalCode,
                    country_code:                  toCountry,
                    address_residential_indicator: 'unknown',
                  },
                  packages: [{
                    weight: { unit: wtUnit, value: preset.weightValue },
                    ...(preset.dimLength && preset.dimWidth && preset.dimHeight
                      ? { dimensions: { unit: dimUnit, length: preset.dimLength, width: preset.dimWidth, height: preset.dimHeight } }
                      : {}),
                  }],
                  order_source_code: 'amazon',
                  items: order.items.map(item => ({
                    name:                   item.title ?? undefined,
                    quantity:               item.quantityOrdered,
                    external_order_id:      order.amazonOrderId,
                    external_order_item_id: item.orderItemId,
                  })),
                },
              }

              const TRANSIENT_RE = /temporarily unavailable|service unavailable|timeout|ETIMEDOUT|ECONNRESET|429|503|502/i
              let cheapest: (typeof allRatesTyped)[number] | undefined
              type V2Rate = NonNullable<Awaited<ReturnType<typeof client.getRatesV2>>['rate_response']>['rates'][number]
              let allRatesTyped: V2Rate[] = []
              for (let attempt = 0; attempt < 3; attempt++) {
                if (attempt > 0) await new Promise(r => setTimeout(r, 2000 * attempt))
                const v2Result = await client.getRatesV2(v2Payload)
                allRatesTyped = v2Result.rate_response?.rates ?? []
                const validRates = allRatesTyped
                  .filter(r => r.validation_status !== 'invalid')
                  .sort((a, b) =>
                    (a.shipping_amount.amount + (a.insurance_amount?.amount ?? 0) + a.other_amount.amount) -
                    (b.shipping_amount.amount + (b.insurance_amount?.amount ?? 0) + b.other_amount.amount)
                  )
                console.log('[apply-package-preset] order=%s v2 rates total=%d valid=%d attempt=%d',
                  order.amazonOrderId, allRatesTyped.length, validRates.length, attempt + 1)
                cheapest = validRates[0]
                if (cheapest) break
                const invalids = v2Result.rate_response?.invalid_rates ?? []
                const firstErr = invalids[0]?.error_messages?.[0]
                if (attempt < 2 && firstErr && TRANSIENT_RE.test(firstErr)) {
                  console.log('[apply-package-preset] V2 transient retry %d: %s', attempt + 1, firstErr)
                  continue
                }
                break
              }
              if (!cheapest) {
                const statuses = allRatesTyped.map(r => `${r.service_code}:${r.validation_status}`).join(', ')
                throw new Error(`No valid rates returned (${allRatesTyped.length} total: ${statuses || 'none'})`)
              }

              rateAmount  = cheapest.shipping_amount.amount + (cheapest.insurance_amount?.amount ?? 0) + cheapest.other_amount.amount
              rateCarrier = cheapest.carrier_friendly_name || cheapest.carrier_code
              rateService = cheapest.service_type || cheapest.service_code
              rateId      = cheapest.rate_id

            } else {
              // ── Non-Amazon orders → V1 rates across all carriers ─────────────
              let v1Carriers
              try { v1Carriers = await client.getCarriers() } catch {
                throw new Error('Failed to load ShipStation carriers')
              }
              const nonAmazonCarriers = v1Carriers.filter(c => !c.code.toLowerCase().includes('amazon'))
              if (nonAmazonCarriers.length === 0) {
                throw new Error('No non-Amazon carriers connected to ShipStation (add UPS/FedEx/USPS)')
              }

              const allV1Rates: { serviceName: string; serviceCode: string; carrierCode: string; shipmentCost: number; otherCost: number; rate_id?: string }[] = []
              for (const c of nonAmazonCarriers) {
                try {
                  const rates = await client.getRates({
                    carrierCode:    c.code,
                    fromPostalCode,
                    fromCity:       from.city,
                    fromState:      from.state,
                    toPostalCode,
                    toCity,
                    toState,
                    toCountry,
                    weight: { value: preset.weightValue, units: preset.weightUnit as 'ounces' | 'pounds' | 'grams' | 'kilograms' },
                    ...(preset.dimLength && preset.dimWidth && preset.dimHeight
                      ? { dimensions: { units: preset.dimUnit as 'inches' | 'centimeters', length: preset.dimLength, width: preset.dimWidth, height: preset.dimHeight } }
                      : {}),
                  } as SSRatesPayload)
                  const hasDims = !!(preset.dimLength && preset.dimWidth && preset.dimHeight)
                  for (const r of rates) {
                    if (hasDims && /flat rate|envelope/i.test(r.serviceName)) continue
                    allV1Rates.push(r)
                  }
                } catch (e) {
                  console.warn('[apply-package-preset] V1 carrier %s error: %s', c.code, e instanceof Error ? e.message : String(e))
                }
              }

              if (allV1Rates.length === 0) {
                throw new Error('No valid rates returned from any carrier (UPS/FedEx/USPS)')
              }

              const cheapest = allV1Rates.sort((a, b) => (a.shipmentCost + a.otherCost) - (b.shipmentCost + b.otherCost))[0]
              rateAmount  = cheapest.shipmentCost + cheapest.otherCost
              rateCarrier = cheapest.carrierCode
              rateService = cheapest.serviceName
              rateId      = cheapest.rate_id
              console.log('[apply-package-preset] order=%s V1 cheapest=%s %s $%s', order.amazonOrderId, rateCarrier, rateService, rateAmount.toFixed(2))
            }

            // ── Persist rate on order ─────────────────────────────────────────
            await prisma.order.update({
              where: { id: order.id },
              data: {
                presetRateAmount:    rateAmount,
                presetRateCarrier:   rateCarrier,
                presetRateService:   rateService,
                presetRateId:        rateId,
                presetRateError:     null,
                presetRateCheckedAt: new Date(),
                presetShipDate:      shipDate ?? null,
              },
            })

            applied++
            send({
              type:          'rate',
              orderId:       order.id,
              amazonOrderId: order.amazonOrderId,
              olmNumber:     order.olmNumber,
              rateAmount,
              rateCarrier,
              rateService,
              rateId,
              error:         null,
            })

          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            errors.push({ orderId: order.id, amazonOrderId: order.amazonOrderId, error: msg })
            try {
              await prisma.order.update({
                where: { id: order.id },
                data:  { presetRateError: msg, presetRateCheckedAt: new Date() },
              })
            } catch { /* best-effort */ }
            send({ type: 'rate', orderId: order.id, amazonOrderId: order.amazonOrderId, olmNumber: order.olmNumber, rateAmount: null, rateCarrier: null, rateService: null, rateId: null, error: msg })
          }

          // Rate-limit: 400ms between orders
          if (i < orders.length - 1) await sleep(400)
        }

        send({ type: 'done', applied, total: orders.length, errors })
      } catch (fatalErr) {
        send({ type: 'error', error: fatalErr instanceof Error ? fatalErr.message : String(fatalErr) })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type':  'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection':    'keep-alive',
    },
  })
}
