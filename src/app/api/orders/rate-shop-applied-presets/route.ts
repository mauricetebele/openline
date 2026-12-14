/**
 * POST /api/orders/rate-shop-applied-presets
 * Body: { orderIds: string[], accountId: string, shipDate?: string }
 *
 * Rate-shops each order using its applied package preset (appliedPackagePresetId).
 * Each order can have a different preset. Orders without an applied preset are skipped.
 *
 * Streams SSE events matching existing format:
 *   { type: 'rate',  orderId, amazonOrderId, olmNumber, rateAmount, rateCarrier, rateService, rateId, presetName, error }
 *   { type: 'done',  applied, total, skipped, errors }
 *   { type: 'error', error }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdmin } from '@/lib/auth-helpers'
import { decrypt } from '@/lib/crypto'
import { ShipStationClient, V2RatesRequest, SSRatesPayload } from '@/lib/shipstation/client'
import { loadFedExCredentials, getRates as getFedExRates, type FedExRateParams, type FedExSignatureType } from '@/lib/fedex/client'
import { getUpsDirectRates } from '@/lib/ups-tracking'
import { clampShipDate } from '@/lib/ship-date'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  orderIds:  z.array(z.string().min(1)).min(1),
  accountId: z.string().min(1),
  shipDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fedexDirectOnly: z.boolean().optional(),
  // Restrict the cheapest-rate selection to a single carrier — for days when
  // only one carrier picks up from the warehouse.
  carrierFilter: z.enum(['all', 'ups', 'fedex']).optional(),
})

/** Classify a rate/carrier by name so we can restrict to UPS-only or FedEx-only. */
function carrierClass(hay: string): 'ups' | 'fedex' | 'usps' | 'other' {
  const s = hay.toLowerCase()
  if (s.includes('fedex')) return 'fedex'
  if (s.includes('usps') || s.includes('surepost') || s.includes('mail innovation') || s.includes('stamps')) return 'usps'
  if (s.includes('ups')) return 'ups'
  return 'other'
}

// Orders are rate-shopped concurrently (NOT sequentially). Each order makes one
// ShipStation V2 rates call (limit ~200/min); at 8 in flight we stay well under
// that while roughly halving wall-clock vs. the previous 4. Going much higher
// risks 429s → retries that would slow it back down.
const CONCURRENCY = 8

// FedEx One Rate covers boxes up to the FedEx Large Box, whose longest side is
// 17.88". Only exclude One Rate services when a package is genuinely larger than
// that — the previous 16" cutoff wrongly dropped valid Large Box shipments
// (e.g. the "6 LB Large Box" preset at 17.5").
const FEDEX_ONE_RATE_MAX_DIM_IN = 18

const UNIT_SINGULAR: Record<string, string> = {
  ounces: 'ounce', pounds: 'pound', grams: 'gram', kilograms: 'kilogram',
  inches: 'inch', centimeters: 'centimeter',
}
function singularUnit(s: string): string {
  return UNIT_SINGULAR[s] ?? s.replace(/s$/, '')
}

/**
 * Estimated transit in days (lower = faster) — used as a tie-breaker so that
 * when two rates cost the same, we pick the FASTER service (e.g. FedEx 2Day
 * One Rate over Express Saver One Rate at an equal price). Prefers the carrier
 * ETA (delivery date, then transit days), falling back to a service-name rank.
 */
function transitEstimateDays(
  r: { deliveryDate?: string | null; transitDays?: number | null; serviceName?: string; serviceCode?: string },
  shipDate?: string,
): number {
  if (r.deliveryDate) {
    const d = Date.parse(r.deliveryDate)
    if (!isNaN(d)) {
      const base = shipDate ? Date.parse(shipDate) : Date.now()
      return Math.max(0, (d - base) / 86_400_000)
    }
  }
  if (r.transitDays != null) return r.transitDays
  const n = `${r.serviceName ?? ''} ${r.serviceCode ?? ''}`.toLowerCase()
  if (/first overnight|priority overnight|standard overnight|overnight|next[ _-]?day/.test(n)) return 1
  if (/2[ _-]?day|second[ _-]?day/.test(n)) return 2
  if (/express saver|3[ _-]?day|third[ _-]?day/.test(n)) return 3
  if (/ground|home delivery/.test(n)) return 5
  return 99
}

/** Cheapest first; on a cost tie, the faster service wins. */
function cheaperThenFaster(
  a: { shipmentCost: number; otherCost: number; deliveryDate?: string | null; transitDays?: number | null; serviceName?: string; serviceCode?: string },
  b: typeof a,
  shipDate?: string,
): number {
  const costDiff = (a.shipmentCost + a.otherCost) - (b.shipmentCost + b.otherCost)
  if (Math.abs(costDiff) > 0.001) return costDiff
  return transitEstimateDays(a, shipDate) - transitEstimateDays(b, shipDate)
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

  const { orderIds, accountId, fedexDirectOnly } = parsed.data
  // Never rate-shop with a past ship date — a tab left open overnight would send
  // yesterday's date, baking it into the rate_id → "Invalid Ship Date" at buy.
  const shipDate = clampShipDate(parsed.data.shipDate)
  const carrierFilter = parsed.data.carrierFilter ?? 'all'

  const orders = await prisma.order.findMany({
    where: { id: { in: orderIds }, accountId },
    include: {
      items: true,
      appliedPackagePreset: true,
    },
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

  const amazonV2CarrierId = ssAccount.amazonCarrierId ?? null
  console.log('[rate-shop-applied-presets] amazonV2CarrierId=%s fedexDirectOnly=%s carrierFilter=%s', amazonV2CarrierId, fedexDirectOnly, carrierFilter)

  // Pre-load FedEx credentials when FedEx Direct mode is requested
  const fedexCreds = fedexDirectOnly ? await loadFedExCredentials() : null
  if (fedexDirectOnly && !fedexCreds) {
    return NextResponse.json({ error: 'FedEx credentials not configured — go to Settings → FedEx' }, { status: 400 })
  }

  const FEDEX_PACKAGING_TYPES = new Set([
    'FEDEX_ENVELOPE', 'FEDEX_PAK', 'FEDEX_SMALL_BOX', 'FEDEX_MEDIUM_BOX',
    'FEDEX_LARGE_BOX', 'FEDEX_EXTRA_LARGE_BOX', 'FEDEX_TUBE',
  ])

  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      function send(data: object) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
      }

      let applied = 0
      let skipped = 0
      const errors: { orderId: string; amazonOrderId: string; error: string }[] = []

      // Pre-cache V1 carriers once (shared across all non-Amazon orders)
      let v1CarriersCache: Awaited<ReturnType<typeof client.getCarriers>> | null = null

      // Simple concurrency limiter — runs up to CONCURRENCY tasks at once
      let running = 0
      const waitQueue: (() => void)[] = []
      async function acquireSlot() {
        if (running >= CONCURRENCY) {
          await new Promise<void>(r => waitQueue.push(r))
        }
        running++
      }
      function releaseSlot() {
        running--
        const next = waitQueue.shift()
        if (next) next()
      }

      try {
        // Process a single order — called concurrently
        const processOrder = async (order: typeof orders[number]) => {
          const preset = order.appliedPackagePreset

          try {
            if (!preset) {
              skipped++
              send({
                type: 'rate', orderId: order.id, amazonOrderId: order.amazonOrderId,
                olmNumber: order.olmNumber, rateAmount: null, rateCarrier: null,
                rateService: null, rateId: null, presetName: null,
                error: 'Skipped: no package preset applied',
              })
              return
            }

            if (order.orderStatus === 'Shipped') {
              throw new Error('Order is already marked as Shipped on Amazon')
            }

            const wtUnit = singularUnit(preset.weightUnit) as 'ounce' | 'pound' | 'gram' | 'kilogram'
            const dimUnit = singularUnit(preset.dimUnit) as 'inch' | 'centimeter'

            // ── Resolve ship-to address ────────────────────────────────────────
            let toName       = order.shipToName     ?? undefined
            let toAddress1   = order.shipToAddress1 ?? ''
            let toAddress2   = order.shipToAddress2 ?? undefined
            let toCity       = order.shipToCity     ?? ''
            let toState      = order.shipToState    ?? ''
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
                  toState      = st.state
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
                console.warn('[rate-shop-applied] order=%s address lookup failed: %s',
                  order.amazonOrderId, addrErr instanceof Error ? addrErr.message : String(addrErr))
              }
            }

            // ── Fetch shipping rates ─────────────────────────────────────────
            let rateAmount:  number
            let rateCarrier: string
            let rateService: string
            let rateId:      string | undefined

            const orderIsAmazon = order.orderSource !== 'backmarket'

            // NOTE: deliver-by filtering was removed — Amazon Buy Shipping now
            // only returns methods that meet the order's deliver-by date, so we
            // simply pick the cheapest (within any carrier restriction).

            if (fedexDirectOnly && fedexCreds) {
              // ── FedEx Direct path — bypass ShipStation entirely ──────────────
              console.log('[rate-shop-applied] order=%s FedEx preset=%s weight=%s%s dims=%sx%sx%s%s',
                order.amazonOrderId, preset.name, preset.weightValue, preset.weightUnit,
                preset.dimLength ?? 0, preset.dimWidth ?? 0, preset.dimHeight ?? 0, preset.dimUnit)
              const fedexWeightUnits: 'LB' | 'KG' =
                preset.weightUnit === 'grams' || preset.weightUnit === 'kilograms' ? 'KG' : 'LB'
              let fedexWeightValue = preset.weightValue
              if (preset.weightUnit === 'ounces') fedexWeightValue = preset.weightValue / 16
              else if (preset.weightUnit === 'grams') fedexWeightValue = preset.weightValue / 1000

              const fedexDimUnits: 'IN' | 'CM' =
                preset.dimUnit === 'centimeters' ? 'CM' : 'IN'

              const isFedExPackaging = preset.packageCode ? FEDEX_PACKAGING_TYPES.has(preset.packageCode) : false

              // Map the preset's confirmation to a FedEx signature option so the
              // returned rate INCLUDES the signature surcharge (otherwise FedEx
              // quotes a no-signature rate that's too cheap).
              const confirmationToSignature: Record<string, FedExSignatureType> = {
                signature: 'DIRECT',
                adult_signature: 'ADULT',
                delivery: 'INDIRECT',
              }
              const fedexSignatureType = preset.confirmation ? confirmationToSignature[preset.confirmation] : undefined

              const fedexParams: FedExRateParams = {
                shipFrom: {
                  streetLines: [from.street1, from.street2].filter(Boolean) as string[],
                  city: from.city,
                  stateOrProvinceCode: from.state,
                  postalCode: fromPostalCode,
                  countryCode: from.country || 'US',
                },
                shipTo: {
                  streetLines: [toAddress1, toAddress2].filter(Boolean) as string[],
                  city: toCity,
                  stateOrProvinceCode: toState,
                  postalCode: toPostalCode,
                  countryCode: toCountry,
                },
                weight: { value: Math.max(fedexWeightValue, 0.1), units: fedexWeightUnits },
                ...(preset.dimLength && preset.dimWidth && preset.dimHeight
                  ? { dimensions: { length: preset.dimLength, width: preset.dimWidth, height: preset.dimHeight, units: fedexDimUnits } }
                  : {}),
                ...(shipDate ? { shipDate } : {}),
                ...(fedexSignatureType ? { signatureType: fedexSignatureType } : {}),
                ...(isFedExPackaging ? { packagingType: preset.packageCode!, oneRate: true } : {}),
              }

              const fedexRates = await getFedExRates(fedexCreds, fedexParams)
              if (fedexRates.length === 0) {
                throw new Error('No FedEx Direct rates returned')
              }

              // Cheapest first; on a cost tie, the faster service wins.
              const sortedFx = fedexRates.sort((a, b) => cheaperThenFaster(a, b, shipDate))
              const cheapest = sortedFx[0]
              if (!cheapest) {
                throw new Error('No FedEx Direct rates returned')
              }

              rateAmount  = cheapest.shipmentCost + cheapest.otherCost
              rateCarrier = cheapest.carrierCode || 'fedex_direct'
              rateService = cheapest.serviceName
              rateId      = cheapest.rate_id

            } else if (orderIsAmazon) {
              if (!amazonV2CarrierId) {
                throw new Error('Amazon carrier ID not configured — go to ShipStation Settings')
              }

              console.log('[rate-shop-applied] order=%s preset=%s weight=%s%s dims=%sx%sx%s%s',
                order.amazonOrderId, preset.name, preset.weightValue, preset.weightUnit,
                preset.dimLength ?? 0, preset.dimWidth ?? 0, preset.dimHeight ?? 0, preset.dimUnit)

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
                  ...('insuranceProvider' in preset && preset.insuranceProvider ? { insurance_provider: preset.insuranceProvider as 'parcelguard' | 'carrier' } : {}),
                  packages: [{
                    weight: { unit: wtUnit, value: preset.weightValue },
                    ...(preset.dimLength && preset.dimWidth && preset.dimHeight
                      ? { dimensions: { unit: dimUnit, length: preset.dimLength, width: preset.dimWidth, height: preset.dimHeight } }
                      : {}),
                    ...('insuredValue' in preset && preset.insuredValue ? { insured_value: { amount: preset.insuredValue as number, currency: 'usd' } } : {}),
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
              let carrierFilteredOut = false
              for (let attempt = 0; attempt < 3; attempt++) {
                if (attempt > 0) await new Promise(r => setTimeout(r, 2000 * attempt))
                const v2Result = await client.getRatesV2(v2Payload)
                allRatesTyped = v2Result.rate_response?.rates ?? []
                const maxDim = Math.max(preset.dimLength ?? 0, preset.dimWidth ?? 0, preset.dimHeight ?? 0)
                const v2Cost = (r: typeof allRatesTyped[number]) =>
                  r.shipping_amount.amount + (r.insurance_amount?.amount ?? 0) + r.other_amount.amount
                const validRates = allRatesTyped
                  .filter(r => r.validation_status !== 'invalid')
                  .filter(r => !(maxDim > FEDEX_ONE_RATE_MAX_DIM_IN && /one rate/i.test(r.service_type || r.service_code)))
                  // Cheapest first; on a cost tie, the faster service wins.
                  .sort((a, b) => {
                    const costDiff = v2Cost(a) - v2Cost(b)
                    if (Math.abs(costDiff) > 0.001) return costDiff
                    return transitEstimateDays({ deliveryDate: a.estimated_delivery_date, transitDays: a.carrier_delivery_days, serviceName: a.service_type, serviceCode: a.service_code }, shipDate)
                         - transitEstimateDays({ deliveryDate: b.estimated_delivery_date, transitDays: b.carrier_delivery_days, serviceName: b.service_type, serviceCode: b.service_code }, shipDate)
                  })
                // Restrict to a single carrier (UPS-only / FedEx-only) when requested.
                const carrierRates = carrierFilter === 'all'
                  ? validRates
                  : validRates.filter(r =>
                      carrierClass(`${r.carrier_friendly_name ?? ''} ${r.carrier_code ?? ''} ${r.service_type ?? ''} ${r.service_code ?? ''}`) === carrierFilter)
                if (carrierFilter !== 'all' && validRates.length > 0 && carrierRates.length === 0) carrierFilteredOut = true
                // Pick the cheapest available rate (Amazon already limits results
                // to methods that meet the deliver-by date).
                cheapest = carrierRates[0]
                if (cheapest) break
                // Check if the failure is transient and worth retrying
                const invalids = v2Result.rate_response?.invalid_rates ?? []
                const firstErr = invalids[0]?.error_messages?.[0]
                if (attempt < 2 && firstErr && TRANSIENT_RE.test(firstErr)) {
                  console.log('[rate-shop-presets] V2 transient retry %d: %s', attempt + 1, firstErr)
                  continue
                }
                break
              }
              if (!cheapest) {
                if (carrierFilteredOut) {
                  throw new Error(`No ${carrierFilter.toUpperCase()} rate available from Amazon Buy Shipping for this order`)
                }
                const statuses = allRatesTyped.map(r => `${r.service_code}:${r.validation_status}`).join(', ')
                throw new Error(`No valid rates returned (${allRatesTyped.length} total: ${statuses || 'none'})`)
              }

              rateAmount  = cheapest.shipping_amount.amount + (cheapest.insurance_amount?.amount ?? 0) + cheapest.other_amount.amount
              rateCarrier = cheapest.carrier_friendly_name || cheapest.carrier_code
              rateService = cheapest.service_type || cheapest.service_code
              rateId      = cheapest.rate_id

            } else if (preset.carrierCode === 'ups_direct' && preset.upsCredentialId) {
              // ── UPS Direct path — use UPS API directly with selected credential ──
              let weightValue = preset.weightValue
              const weightUnit: 'LBS' | 'KGS' = /gram|kilo/i.test(preset.weightUnit) ? 'KGS' : 'LBS'
              if (preset.weightUnit === 'ounces') weightValue = preset.weightValue / 16
              else if (preset.weightUnit === 'grams') weightValue = preset.weightValue / 1000

              const dimUnit: 'IN' | 'CM' = /cent|cm/i.test(preset.dimUnit) ? 'CM' : 'IN'

              const upsRates = await getUpsDirectRates({
                fromAddress: {
                  line1: from.street1,
                  city: from.city,
                  state: from.state,
                  postal: fromPostalCode,
                  country: from.country || 'US',
                },
                toAddress: {
                  line1: toAddress1,
                  line2: toAddress2,
                  city: toCity,
                  state: toState,
                  postal: toPostalCode,
                  country: toCountry,
                },
                weight: { value: weightValue, unit: weightUnit },
                dimensions: preset.dimLength && preset.dimWidth && preset.dimHeight
                  ? { length: preset.dimLength, width: preset.dimWidth, height: preset.dimHeight, unit: dimUnit }
                  : undefined,
                confirmation: (preset.confirmation ?? 'none') as 'none' | 'delivery' | 'signature' | 'adult_signature',
              }, preset.upsCredentialId)

              if (upsRates.length === 0) throw new Error('No UPS Direct rates returned')

              // Pick ground if available, else cheapest
              const ground = upsRates.find(r => /ground/i.test(r.serviceName))
              const best = ground ?? upsRates.sort((a, b) => (a.negotiatedCost ?? a.shipmentCost) - (b.negotiatedCost ?? b.shipmentCost))[0]
              const cost = best.negotiatedCost ?? best.shipmentCost

              console.log('[rate-shop-applied] order=%s UPS Direct rate=%s $%s', order.amazonOrderId, best.serviceName, cost.toFixed(2))

              rateAmount  = cost
              rateCarrier = 'ups_direct'
              rateService = best.serviceName
              rateId      = undefined

            } else {
              // ── Non-Amazon orders (BackMarket) → try UPS first, then all carriers ──
              if (!v1CarriersCache) {
                try { v1CarriersCache = await client.getCarriers() } catch {
                  throw new Error('Failed to load ShipStation carriers')
                }
              }
              const nonAmazonCarriers = v1CarriersCache.filter(c => !c.code.toLowerCase().includes('amazon'))
              if (nonAmazonCarriers.length === 0) {
                throw new Error('No non-Amazon carriers connected to ShipStation (add UPS/FedEx/USPS)')
              }

              type V1Rate = { serviceName: string; serviceCode: string; carrierCode: string; shipmentCost: number; otherCost: number; rate_id?: string }
              const ratePayloadBase = {
                packageCode:    preset.packageCode ?? undefined,
                fromPostalCode,
                fromCity:       from.city,
                fromState:      from.state,
                toPostalCode,
                toCity,
                toState,
                toCountry,
                weight: { value: preset.weightValue, units: preset.weightUnit as 'ounces' | 'pounds' | 'grams' | 'kilograms' } as const,
                ...(preset.dimLength && preset.dimWidth && preset.dimHeight
                  ? { dimensions: { units: preset.dimUnit as 'inches' | 'centimeters', length: preset.dimLength, width: preset.dimWidth, height: preset.dimHeight } }
                  : {}),
              }
              const hasDims = !!(preset.dimLength && preset.dimWidth && preset.dimHeight)
              const isFlatRatePkg = preset.packageCode && /flat_rate|envelope|regional_rate/i.test(preset.packageCode)

              // Step 1: Try UPS carrier, filtering out USPS-via-UPS services (SurePost, Mail Innovations)
              const upsCarrier = nonAmazonCarriers.find(c => c.code === 'ups_walleted' || c.code === 'ups')
              let upsRates: V1Rate[] = []
              if (upsCarrier) {
                try {
                  const raw = await client.getRates({ carrierCode: upsCarrier.code, ...ratePayloadBase } as SSRatesPayload)
                  for (const r of raw) {
                    if (hasDims && !isFlatRatePkg && /flat rate|envelope/i.test(r.serviceName)) continue
                    if (/usps|surepost|mail innovations/i.test(r.serviceName)) continue
                    upsRates.push({ ...r, carrierCode: r.carrierCode || upsCarrier.code })
                  }
                } catch (e) {
                  console.warn('[rate-shop-applied] UPS carrier %s error: %s', upsCarrier.code, e instanceof Error ? e.message : String(e))
                }
              }

              let chosen: V1Rate | undefined
              if (upsRates.length > 0) {
                const ground = upsRates.find(r => /ground/i.test(r.serviceName))
                chosen = ground ?? upsRates.sort((a, b) => (a.shipmentCost + a.otherCost) - (b.shipmentCost + b.otherCost))[0]
                console.log('[rate-shop-applied] order=%s BM UPS rate=%s %s $%s', order.amazonOrderId, chosen.carrierCode, chosen.serviceName, (chosen.shipmentCost + chosen.otherCost).toFixed(2))
              } else {
                // Step 2: No UPS rate — fall back to ALL non-Amazon carriers
                const allV1Rates: V1Rate[] = []
                for (const c of nonAmazonCarriers) {
                  try {
                    const rates = await client.getRates({ carrierCode: c.code, ...ratePayloadBase } as SSRatesPayload)
                    for (const r of rates) {
                      if (hasDims && !isFlatRatePkg && /flat rate|envelope/i.test(r.serviceName)) continue
                      allV1Rates.push({ ...r, carrierCode: r.carrierCode || c.code })
                    }
                  } catch (e) {
                    console.warn('[rate-shop-applied] V1 carrier %s error: %s', c.code, e instanceof Error ? e.message : String(e))
                  }
                }
                if (allV1Rates.length === 0) {
                  throw new Error('No valid rates returned from any carrier (UPS/FedEx/USPS)')
                }
                chosen = allV1Rates.sort((a, b) => (a.shipmentCost + a.otherCost) - (b.shipmentCost + b.otherCost))[0]
                console.log('[rate-shop-applied] order=%s BM fallback cheapest=%s %s $%s', order.amazonOrderId, chosen.carrierCode, chosen.serviceName, (chosen.shipmentCost + chosen.otherCost).toFixed(2))
              }

              rateAmount  = chosen.shipmentCost + chosen.otherCost
              rateCarrier = chosen.carrierCode
              rateService = chosen.serviceName
              rateId      = chosen.rate_id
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
              presetName:    preset.name,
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
            send({ type: 'rate', orderId: order.id, amazonOrderId: order.amazonOrderId, olmNumber: order.olmNumber, rateAmount: null, rateCarrier: null, rateService: null, rateId: null, presetName: null, error: msg })
          }
        }

        // Launch all orders with concurrency limit
        await Promise.all(orders.map(async (order) => {
          await acquireSlot()
          try {
            await processOrder(order)
          } finally {
            releaseSlot()
          }
        }))

        send({ type: 'done', applied, total: orders.length, skipped, errors })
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
