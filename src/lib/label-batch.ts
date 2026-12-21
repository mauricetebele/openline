/**
 * Background label-batch processor.
 *
 * Called fire-and-forget from POST /api/orders/label-batch.
 * Runs entirely server-side so the browser can be closed mid-batch.
 *
 * If the function approaches the Vercel execution time limit (maxDuration=300s),
 * it saves progress and triggers a continuation via an internal API call,
 * allowing batches of unlimited size to process seamlessly.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ShipStationClient, SSLabelPayload } from '@/lib/shipstation/client'
import { decrypt } from '@/lib/crypto'
import { loadFedExCredentials, createShipment, type FedExShipmentParams } from '@/lib/fedex/client'
import { generateOutboundLabel, RETURN_ADDRESS as UPS_RETURN_ADDRESS, type ReturnLabelRequest as UpsLabelRequest } from '@/lib/ups-tracking'
import { enrichSingleOrderAddress } from '@/lib/shipstation/enrich-orders'
import { clampShipDate } from '@/lib/ship-date'

/** Leave 30s of headroom before the Vercel timeout to safely chain */
const MAX_RUN_MS = 260_000 // 4 min 20s (out of 5 min maxDuration)
/** A RUNNING item untouched longer than this is assumed abandoned (crashed
 *  worker) and may be re-claimed. Must exceed a single label purchase. */
const STALE_ITEM_MS = 180_000 // 3 min

export async function runLabelBatch(batchId: string): Promise<void> {
  const startedAt = Date.now()

  // ── 1. Mark batch RUNNING ──────────────────────────────────────────────────
  await prisma.labelBatch.update({
    where: { id: batchId },
    data:  { status: 'RUNNING' },
  })

  // ── 2. Load ShipStation account & create client ───────────────────────────
  const ssAccount = await prisma.shipStationAccount.findFirst({
    where:   { isActive: true },
    orderBy: { createdAt: 'asc' },
    select:  { apiKeyEnc: true, apiSecretEnc: true, v2ApiKeyEnc: true },
  })
  if (!ssAccount) {
    await prisma.labelBatch.update({
      where: { id: batchId },
      data:  { status: 'FAILED', completedAt: new Date() },
    })
    throw new Error('No active ShipStation account found')
  }

  const v2ApiKey = ssAccount.v2ApiKeyEnc ? decrypt(ssAccount.v2ApiKeyEnc) : null
  const ssClient = new ShipStationClient(
    decrypt(ssAccount.apiKeyEnc),
    ssAccount.apiSecretEnc ? decrypt(ssAccount.apiSecretEnc) : '',
    v2ApiKey,
  )

  // ── 3. Fetch default warehouse + FedEx creds in parallel to cut startup time
  //      before the first label buys. ─────────────────────────────────────────
  const [warehouses, fedexCreds] = await Promise.all([
    ssClient.hasV1Auth ? ssClient.getWarehouses() : ssClient.getV2Warehouses(),
    loadFedExCredentials(),
  ])
  const warehouse  = warehouses.find(w => w.isDefault) ?? warehouses[0]
  if (!warehouse) {
    await prisma.labelBatch.update({
      where: { id: batchId },
      data:  { status: 'FAILED', completedAt: new Date() },
    })
    throw new Error('No warehouses configured in ShipStation')
  }

  const from           = warehouse.originAddress
  const fromPostalCode = from.postalCode.split('-')[0].trim()

  const FEDEX_PACKAGING_TYPES = new Set([
    'FEDEX_ENVELOPE', 'FEDEX_PAK', 'FEDEX_SMALL_BOX', 'FEDEX_MEDIUM_BOX',
    'FEDEX_LARGE_BOX', 'FEDEX_EXTRA_LARGE_BOX', 'FEDEX_TUBE',
  ])

  // ── 4. Load batch with claimable items: PENDING, plus RUNNING items abandoned
  //      by a crashed worker (stale). Each is atomically claimed in the loop, so
  //      this invocation can safely run alongside another (client re-trigger +
  //      resume cron) without double-processing. ─────────────────────────────
  const staleCutoff = new Date(Date.now() - STALE_ITEM_MS)
  const batch = await prisma.labelBatch.findUnique({
    where:   { id: batchId },
    include: {
      items: {
        where: {
          OR: [
            { status: 'PENDING' },
            { status: 'RUNNING', updatedAt: { lt: staleCutoff } },
          ],
        },
        include: {
          order: {
            include: { appliedPreset: true, appliedPackagePreset: true },
          },
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  })
  if (!batch) throw new Error(`Batch ${batchId} not found`)

  // Nothing claimable right now — finalize only if truly done (no item left in a
  // non-terminal state across the whole batch), else leave it for the resume path.
  if (batch.items.length === 0) {
    await finalizeLabelBatchIfDone(batchId)
    return
  }

  let completedCount = batch.completed
  let failedCount    = batch.failed

  // ── 5. Process each item sequentially ────────────────────────────────────
  for (const item of batch.items) {
    // ── Time check: if approaching the limit, stop gracefully ───────────────
    // The client polling loop will detect the stall and re-trigger /continue.
    if (Date.now() - startedAt > MAX_RUN_MS) {
      console.log('[LabelBatch] batch=%s approaching timeout after %ds, stopping for %d remaining items (client will re-trigger)',
        batchId, Math.round((Date.now() - startedAt) / 1000), batch.items.length - batch.items.indexOf(item))
      return // exit gracefully — client re-triggers via /continue
    }

    const order = item.order

    // ── Atomically CLAIM the item (PENDING, or a stale RUNNING left by a crash).
    //    If another concurrent worker already claimed it, count is 0 — skip. This
    //    is the single gate that makes concurrent invocations safe. ───────────
    const claim = await prisma.labelBatchItem.updateMany({
      where: {
        id: item.id,
        OR: [
          { status: 'PENDING' },
          { status: 'RUNNING', updatedAt: { lt: staleCutoff } },
        ],
      },
      data: { status: 'RUNNING' },
    })
    if (claim.count === 0) continue // another worker owns this item

    // ── Idempotency: if a label already exists (bought on a prior run that
    //    crashed before recording, or elsewhere), never re-buy — just finish. ──
    const existing = await prisma.orderLabel.findUnique({
      where:  { orderId: order.id },
      select: { trackingNumber: true },
    })
    if (existing?.trackingNumber) {
      // Only advance orders still being processed — never drag an already
      // shipped/cancelled/old order backward into AWAITING_VERIFICATION.
      if (order.workflowStatus === 'PROCESSING') {
        await prisma.order.update({
          where: { id: order.id },
          data:  { workflowStatus: 'AWAITING_VERIFICATION' },
        }).catch(() => {})
      }
      completedCount++
      await prisma.labelBatchItem.update({ where: { id: item.id }, data: { status: 'COMPLETED' } })
      await prisma.labelBatch.update({ where: { id: batchId }, data: { completed: completedCount } })
      continue
    }

    try {
      // Reject orders Amazon has already marked as shipped
      if (order.orderStatus === 'Shipped') {
        throw new Error('Order is already marked as Shipped on Amazon')
      }

      let trackingNumber = ''
      let labelData = ''
      let labelFormat = ''
      let shipmentCost: number | undefined
      let insuranceCost: number | undefined
      let carrier: string | undefined
      let serviceCode: string | undefined
      let ssShipmentId: string | undefined

      // Retry wrapper for transient carrier errors
      const TRANSIENT_PATTERNS = /temporarily unavailable|service unavailable|timeout|ETIMEDOUT|ECONNRESET|rate limit|429|503|502/i
      const MAX_RETRIES = 2
      let lastErr: Error | null = null
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          if (attempt > 0) {
            console.log('[LabelBatch] orderId=%s retry %d/%d after transient error: %s',
              order.id, attempt, MAX_RETRIES, lastErr?.message)
            await new Promise(r => setTimeout(r, 3000 * attempt)) // 3s, 6s backoff
          }
          lastErr = null

      const isFedExDirect = order.presetRateCarrier === 'fedex_direct' ||
        order.appliedPreset?.carrierCode === 'fedex_direct'
      const isUpsDirect = order.presetRateCarrier === 'ups_direct' ||
        order.appliedPreset?.carrierCode === 'ups_direct'

      // Effective preset for the label: the manually-applied ShippingPreset if any,
      // otherwise a virtual one built from a BM shipping rule's captured rate +
      // the order's applied PACKAGE preset (box dims). Lets rule-applied orders buy
      // without a ShippingPreset.
      const effPreset = order.appliedPreset ?? (order.presetRateServiceCode && order.appliedPackagePreset ? {
        carrierCode:     order.presetRateCarrier ?? '',
        serviceCode:     order.presetRateServiceCode,
        packageCode:     order.appliedPackagePreset.packageCode,
        weightValue:     order.appliedPackagePreset.weightValue,
        weightUnit:      order.appliedPackagePreset.weightUnit,
        dimLength:       order.appliedPackagePreset.dimLength,
        dimWidth:        order.appliedPackagePreset.dimWidth,
        dimHeight:       order.appliedPackagePreset.dimHeight,
        dimUnit:         order.appliedPackagePreset.dimUnit,
        confirmation:    order.presetRateConfirmation ?? order.appliedPackagePreset.confirmation,
        upsCredentialId: order.presetRateUpsCredentialId,
        insuredValue:    null as number | null,
        insuranceProvider: null as string | null,
      } : null)

      if (isUpsDirect) {
        // ── UPS Direct path: create shipment via UPS API ─────────────────────
        const preset = effPreset
        if (!preset) {
          throw new Error('No applied preset found on order — re-apply preset before batching')
        }
        if (!preset.serviceCode) {
          throw new Error('Preset has no service code — select a UPS service on the preset')
        }

        const toPostalCode = (order.shipToPostal ?? '').split('-')[0].trim()
        if (!toPostalCode || !order.shipToCity) {
          throw new Error('Order ship-to address is incomplete — sync from ShipStation first')
        }

        let upsWeightUnit: 'LBS' | 'OZS' = 'LBS'
        let upsWeightValue = preset.weightValue
        if (preset.weightUnit === 'ounces') upsWeightUnit = 'OZS'
        else if (preset.weightUnit === 'grams') { upsWeightValue = preset.weightValue / 453.592 }
        else if (preset.weightUnit === 'kilograms') { upsWeightValue = preset.weightValue * 2.20462 }

        const upsDimUnit: 'IN' | 'CM' = preset.dimUnit === 'centimeters' ? 'CM' : 'IN'

        const upsReq: UpsLabelRequest = {
          shipFromName:     order.shipToName ?? 'Customer',
          shipFromAddress1: order.shipToAddress1 ?? '',
          shipFromAddress2: order.shipToAddress2 ?? '',
          shipFromCity:     order.shipToCity ?? '',
          shipFromState:    order.shipToState ?? '',
          shipFromPostal:   toPostalCode,
          shipFromCountry:  order.shipToCountry ?? 'US',
          serviceCode:      preset.serviceCode,
          weightValue:      Math.max(upsWeightValue, 0.1),
          weightUnit:       upsWeightUnit,
          length:           preset.dimLength ?? undefined,
          width:            preset.dimWidth ?? undefined,
          height:           preset.dimHeight ?? undefined,
          dimUnit:          upsDimUnit,
          description:      'Outbound Shipment',
          referenceNumber:  order.amazonOrderId,
          confirmation:     ((order.presetRateConfirmation ?? preset.confirmation) as UpsLabelRequest['confirmation']) ?? undefined,
        }

        const upsResult = await generateOutboundLabel(upsReq, preset.upsCredentialId ?? order.presetRateUpsCredentialId ?? undefined)
        trackingNumber = upsResult.trackingNumber
        labelData      = upsResult.labelBase64
        labelFormat    = upsResult.labelFormat  // 'pdf'
        shipmentCost   = order.presetRateAmount ? Number(order.presetRateAmount)
                       : upsResult.shipmentCost ? parseFloat(upsResult.shipmentCost) : undefined
        carrier        = 'ups_direct'
        serviceCode    = preset.serviceCode

      } else if (isFedExDirect) {
        // ── FedEx Direct path: create shipment via FedEx API ────────────────
        if (!fedexCreds) {
          throw new Error('FedEx credentials not configured — go to Settings → FedEx')
        }
        const preset = effPreset
        if (!preset) {
          throw new Error('No applied preset found on order — re-apply preset before batching')
        }
        if (!preset.serviceCode) {
          throw new Error('Preset has no service code — select a FedEx service on the preset')
        }

        const toPostalCode = (order.shipToPostal ?? '').split('-')[0].trim()
        if (!toPostalCode || !order.shipToCity) {
          throw new Error('Order ship-to address is incomplete — sync from ShipStation first')
        }

        const fedexWeightUnits: 'LB' | 'KG' =
          preset.weightUnit === 'grams' || preset.weightUnit === 'kilograms' ? 'KG' : 'LB'
        let fedexWeightValue = preset.weightValue
        if (preset.weightUnit === 'ounces') fedexWeightValue = preset.weightValue / 16
        else if (preset.weightUnit === 'grams') fedexWeightValue = preset.weightValue / 1000

        const fedexDimUnits: 'IN' | 'CM' =
          preset.dimUnit === 'centimeters' ? 'CM' : 'IN'

        // One Rate: a shipping rule's choice (persisted on the order) wins; else
        // derive it from the preset's FedEx packaging code.
        const ruleOneRatePkg = order.presetRateFedexOneRate ? order.presetRateFedexPackaging : null
        const presetOneRatePkg = preset.packageCode && FEDEX_PACKAGING_TYPES.has(preset.packageCode) ? preset.packageCode : null
        const oneRatePackaging = ruleOneRatePkg ?? presetOneRatePkg
        const isFedExPackaging = !!oneRatePackaging

        const shipParams: FedExShipmentParams = {
          shipFrom: {
            streetLines: [from.street1, from.street2].filter(Boolean) as string[],
            city: from.city,
            stateOrProvinceCode: from.state,
            postalCode: fromPostalCode,
            countryCode: from.country || 'US',
            personName: from.name,
            phone: from.phone ?? '555-555-5555',
          },
          shipTo: {
            streetLines: [order.shipToAddress1, order.shipToAddress2].filter(Boolean) as string[],
            city: order.shipToCity ?? '',
            stateOrProvinceCode: order.shipToState ?? '',
            postalCode: toPostalCode,
            countryCode: order.shipToCountry ?? 'US',
            personName: order.shipToName ?? '',
            phone: order.shipToPhone ?? '555-555-5555',
          },
          weight: { value: Math.max(fedexWeightValue, 0.1), units: fedexWeightUnits },
          dimensions: preset.dimLength && preset.dimWidth && preset.dimHeight
            ? { length: preset.dimLength, width: preset.dimWidth, height: preset.dimHeight, units: fedexDimUnits }
            : { length: 1, width: 1, height: 1, units: 'IN' },
          serviceType: preset.serviceCode,
          shipDate: clampShipDate(order.presetShipDate),
          ...(isFedExPackaging ? { packagingType: oneRatePackaging!, oneRate: true } : {}),
        }

        const label = await createShipment(fedexCreds, shipParams, batch.isTest)
        trackingNumber = label.trackingNumber
        labelData      = label.labelData
        labelFormat    = label.labelFormat
        shipmentCost   = order.presetRateAmount ? Number(order.presetRateAmount) : undefined
        carrier        = 'fedex_direct'
        serviceCode    = preset.serviceCode

      } else if (order.presetRateId) {
        // ── V2 path: buy from captured rate ID ──────────────────────────────
        const label = await ssClient.createLabelV2FromRate(order.presetRateId, {
          testLabel: batch.isTest,
          shipDate: clampShipDate(order.presetShipDate),
        })
        trackingNumber = label.trackingNumber
        labelData      = label.labelData
        labelFormat    = label.labelFormat
        shipmentCost   = label.shipmentCost
        carrier        = order.presetRateCarrier ?? undefined
        serviceCode    = order.presetRateService ?? undefined
        ssShipmentId   = label.shipmentId ? String(label.shipmentId) : undefined

      } else {
        // ── V1 path: direct createLabel with preset parameters ───────────────
        const preset = effPreset
        if (!preset) {
          throw new Error('No applied preset found on order — re-apply preset before batching')
        }
        const v1Carrier = order.presetRateCarrier || preset.carrierCode
        if (!v1Carrier) {
          throw new Error('No carrier captured on order — apply a preset first')
        }
        if (!preset.serviceCode) {
          throw new Error(
            'Preset has no service code configured. ' +
            'For cheapest-rate presets, re-apply to capture the specific service, then batch again.',
          )
        }

        const toPostalCode = (order.shipToPostal ?? '').split('-')[0].trim()
        if (!toPostalCode || !order.shipToCity) {
          throw new Error('Order ship-to address is incomplete — sync from ShipStation first')
        }

        const dims: SSLabelPayload['dimensions'] =
          preset.dimLength && preset.dimWidth && preset.dimHeight
            ? {
                units:  preset.dimUnit as 'inches' | 'centimeters',
                length: preset.dimLength,
                width:  preset.dimWidth,
                height: preset.dimHeight,
              }
            : { units: 'inches', length: 1, width: 1, height: 1 }

        const labelPayload: SSLabelPayload = {
          carrierCode:  v1Carrier,
          serviceCode:  preset.serviceCode,
          packageCode:  preset.packageCode ?? undefined,
          confirmation: ((order.presetRateConfirmation ?? preset.confirmation) as SSLabelPayload['confirmation']) ?? undefined,
          shipDate:     clampShipDate(order.presetShipDate),
          weight: {
            value: preset.weightValue,
            units: preset.weightUnit as 'ounces' | 'pounds' | 'grams' | 'kilograms',
          },
          dimensions: dims,
          shipFrom: {
            name:       from.name,
            street1:    from.street1,
            street2:    from.street2 ?? undefined,
            city:       from.city,
            state:      from.state,
            postalCode: fromPostalCode,
            country:    from.country || 'US',
            phone:      from.phone ?? undefined,
          },
          shipTo: {
            name:       order.shipToName    ?? '',
            street1:    order.shipToAddress1 ?? '',
            street2:    order.shipToAddress2 ?? undefined,
            city:       order.shipToCity    ?? '',
            state:      order.shipToState   ?? '',
            postalCode: toPostalCode,
            country:    order.shipToCountry ?? 'US',
            phone:      order.shipToPhone   ?? undefined,
          },
          orderNumber: order.amazonOrderId,
          testLabel:   batch.isTest,
          ...(preset.insuredValue ? {
            insuranceOptions: {
              provider: preset.insuranceProvider ?? 'parcelguard',
              insureShipment: true,
              insuredValue: preset.insuredValue,
            },
          } : {}),
        }

        const label = await ssClient.createLabel(labelPayload)
        trackingNumber = label.trackingNumber
        labelData      = label.labelData
        labelFormat    = label.labelFormat
        shipmentCost   = label.shipmentCost
        insuranceCost  = label.insuranceCost
        carrier        = preset.carrierCode
        serviceCode    = preset.serviceCode
        ssShipmentId   = label.shipmentId ? String(label.shipmentId) : undefined
      }

          break // Label created successfully — exit retry loop
        } catch (retryErr: unknown) {
          lastErr = retryErr instanceof Error ? retryErr : new Error(String(retryErr))
          if (attempt < MAX_RETRIES && TRANSIENT_PATTERNS.test(lastErr.message)) {
            continue // Retry on transient errors
          }
          throw lastErr // Non-transient or final attempt — propagate
        }
      } // end retry loop

      // ── Success: save label and advance order status ──────────────────────
      await prisma.orderLabel.upsert({
        where:  { orderId: order.id },
        create: {
          orderId:        order.id,
          trackingNumber,
          labelData,
          labelFormat,
          shipmentCost:   shipmentCost   ?? null,
          insuranceCost:  insuranceCost  ?? null,
          carrier:        carrier        ?? null,
          serviceCode:    serviceCode    ?? null,
          isTest:         batch.isTest,
          ssShipmentId:   ssShipmentId   ?? null,
        },
        update: {
          trackingNumber,
          labelData,
          labelFormat,
          shipmentCost:   shipmentCost   ?? null,
          insuranceCost:  insuranceCost  ?? null,
          carrier:        carrier        ?? null,
          serviceCode:    serviceCode    ?? null,
          isTest:         batch.isTest,
          ssShipmentId:   ssShipmentId   ?? null,
          createdAt:      new Date(),
        },
      })

      if (order.workflowStatus === 'PROCESSING') {
        await prisma.order.update({
          where: { id: order.id },
          data:  { workflowStatus: 'AWAITING_VERIFICATION' },
        })
      }

      // Backfill address from ShipStation if missing (non-blocking)
      if (!order.shipToAddress1 || !order.ssOrderId) {
        enrichSingleOrderAddress(order.id, order.amazonOrderId).catch(() => {})
      }

      completedCount++
      await prisma.labelBatchItem.update({
        where: { id: item.id },
        data:  { status: 'COMPLETED' },
      })
      await prisma.labelBatch.update({
        where: { id: batchId },
        data:  { completed: completedCount },
      })

    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[LabelBatch] orderId=%s error=%s', order.id, msg)

      // Check if a label already exists for this order (e.g. from a prior attempt
      // that succeeded on the carrier side but failed to record locally, or from
      // an "overfill" error meaning Amazon already has a shipment for these items).
      const existingLabel = await prisma.orderLabel.findUnique({
        where: { orderId: order.id },
        select: { trackingNumber: true },
      })
      if (existingLabel?.trackingNumber) {
        console.log('[LabelBatch] orderId=%s has existing label (tracking=%s) — treating as success despite error: %s',
          order.id, existingLabel.trackingNumber, msg)
        // Ensure order status is advanced — but only if still being processed.
        if (order.workflowStatus === 'PROCESSING') {
          await prisma.order.update({
            where: { id: order.id },
            data:  { workflowStatus: 'AWAITING_VERIFICATION' },
          }).catch(() => {})
        }
        completedCount++
        await prisma.labelBatchItem.update({
          where: { id: item.id },
          data:  { status: 'COMPLETED' },
        })
        await prisma.labelBatch.update({
          where: { id: batchId },
          data:  { completed: completedCount },
        })
      } else {
        failedCount++
        await prisma.labelBatchItem.update({
          where: { id: item.id },
          data:  { status: 'FAILED', error: msg },
        })
        await prisma.labelBatch.update({
          where: { id: batchId },
          data:  { failed: failedCount },
        })
      }
    }
  }

  // ── 6. Finalize — only COMPLETE when every item is terminal (a concurrent
  //      worker may still be finishing some). Otherwise leave RUNNING for the
  //      resume path (client re-trigger / cron) to finish and finalize. ───────
  await finalizeLabelBatchIfDone(batchId)
}

/**
 * Marks a batch COMPLETED only when no item is still PENDING/RUNNING, syncing the
 * completed/failed counters to the true item counts. Safe to call from multiple
 * workers / the reaper. No-op while work remains.
 */
export async function finalizeLabelBatchIfDone(batchId: string): Promise<boolean> {
  const [remaining, completed, failed] = await Promise.all([
    prisma.labelBatchItem.count({ where: { batchId, status: { in: ['PENDING', 'RUNNING'] } } }),
    prisma.labelBatchItem.count({ where: { batchId, status: 'COMPLETED' } }),
    prisma.labelBatchItem.count({ where: { batchId, status: 'FAILED' } }),
  ])
  if (remaining > 0) {
    // keep counters fresh for the progress UI while work continues
    await prisma.labelBatch.update({ where: { id: batchId }, data: { completed, failed } }).catch(() => {})
    return false
  }
  await prisma.labelBatch.update({
    where: { id: batchId },
    data:  { status: 'COMPLETED', completedAt: new Date(), completed, failed },
  })
  return true
}

/**
 * Dead-letter reaper: force-fail batches that have made NO progress for a long
 * time (genuinely stuck — e.g. a persistent config error). Progress-based, so a
 * long-but-advancing batch is never killed. Called from the status endpoints.
 */
const STALL_FAIL_MS = 20 * 60 * 1000 // 20 min with zero item activity
export async function reapStuckLabelBatches(): Promise<void> {
  const running = await prisma.labelBatch.findMany({
    where:  { status: 'RUNNING' },
    select: { id: true, createdAt: true, items: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 } },
  })
  const cutoff = Date.now() - STALL_FAIL_MS
  for (const b of running) {
    const lastTouch = b.items[0]?.updatedAt ?? b.createdAt
    if (lastTouch.getTime() >= cutoff) continue // still progressing — leave it
    const timedOut = await prisma.labelBatchItem.updateMany({
      where: { batchId: b.id, status: { in: ['PENDING', 'RUNNING'] } },
      data:  { status: 'FAILED', error: 'Batch stalled — no progress for 20 minutes' },
    })
    await prisma.labelBatch.update({
      where: { id: b.id },
      data:  { status: 'COMPLETED', completedAt: new Date(), failed: { increment: timedOut.count } },
    })
  }
}


/**
 * Creates a label batch for the given orders using the label-batch rules:
 * only PROCESSING orders with a captured rate (V2 rate ID, carrier, or amount)
 * and no rate error are included. Shared by POST /api/orders/label-batch (the
 * manual Label Batch button) and the Auto Process cycle. Pass `db` to run
 * inside a transaction. Returns null when no order is eligible.
 */
export async function createLabelBatchForOrders(
  orderIds: string[],
  opts: { isTest?: boolean; db?: Prisma.TransactionClient } = {},
): Promise<{ batchId: string; totalOrders: number; orderIds: string[] } | null> {
  const db = opts.db ?? prisma

  // Load PROCESSING orders — only eligible ones proceed
  const candidates = await db.order.findMany({
    where: {
      id:             { in: orderIds },
      workflowStatus: 'PROCESSING',
    },
    select: {
      id:               true,
      presetRateId:     true,
      presetRateCarrier: true,
      presetRateAmount: true,
      presetRateError:  true,
      appliedPresetId:  true,
    },
  })

  // Eligible: no rate error AND has a captured rate (V2 rate ID, carrier, or amount)
  const eligible = candidates.filter(o =>
    !o.presetRateError &&
    (o.presetRateId != null || o.presetRateCarrier != null || o.presetRateAmount != null),
  )
  if (eligible.length === 0) return null

  const batch = await db.labelBatch.create({
    data: {
      isTest:      opts.isTest ?? false,
      totalOrders: eligible.length,
      items: {
        create: eligible.map(o => ({ orderId: o.id })),
      },
    },
  })
  return { batchId: batch.id, totalOrders: eligible.length, orderIds: eligible.map(o => o.id) }
}
