import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { detectCarrier } from '@/lib/ups-tracking'

const CARRIER_DISPLAY: Record<string, string> = {
  UPS: 'UPS',
  USPS: 'USPS',
  FEDEX: 'FedEx',
  AMZL: 'Amazon Logistics',
}

/** Normalize carrier to a standard name for filtering */
function normalizeCarrier(display: string | null): string | null {
  if (!display) return null
  const u = display.toUpperCase()
  if (u.includes('UPS')) return 'UPS'
  if (u.includes('FEDEX') || u.includes('FDX')) return 'FedEx'
  if (u.includes('USPS') || u.includes('US POSTAL') || u.includes('STAMPS')) return 'USPS'
  return display
}

/** Resolve a human-readable carrier name from raw fields + tracking number */
function resolveCarrier(rawCarrier: string | null, tracking: string | null): string | null {
  // If we already have a clean carrier name (not a generic placeholder), use it
  if (rawCarrier && !/buy.shipping|amazon_buy/i.test(rawCarrier)) return rawCarrier

  // Detect from tracking number
  if (tracking) {
    const detected = detectCarrier(tracking)
    if (detected !== 'UNKNOWN') return CARRIER_DISPLAY[detected] ?? detected
  }

  return rawCarrier
}

/** UTC offset (e.g. "-05:00" EST / "-04:00" EDT) for a YYYY-MM-DD in Eastern time. */
function easternOffset(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`) // noon UTC — unambiguous for the date's offset
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', timeZoneName: 'longOffset',
  }).formatToParts(d).find(p => p.type === 'timeZoneName')?.value ?? 'GMT-05:00'
  const m = name.match(/GMT([+-]\d{2}:\d{2})/)
  return m ? m[1] : '-05:00'
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = req.nextUrl
  const startDate = searchParams.get('startDate')
  const endDate = searchParams.get('endDate')

  if (!startDate || !endDate) {
    return NextResponse.json({ error: 'startDate and endDate are required' }, { status: 400 })
  }

  // Filter dates are America/New_York (warehouse) calendar days, converted to the
  // correct UTC instants — DST-aware, per-date — so an afternoon-EST shipment
  // isn't pushed onto the next UTC day. (shippedAt/label.createdAt are UTC.)
  const start = new Date(`${startDate}T00:00:00.000${easternOffset(startDate)}`)
  const end = new Date(`${endDate}T23:59:59.999${easternOffset(endDate)}`)

  const [orders, wholesaleOrders, vendorLabels, fbaShipments, repairOrders] = await Promise.all([
    prisma.order.findMany({
      where: {
        workflowStatus: 'SHIPPED',
        // Exclude FBA (AFN) but keep channel-less orders (null) like accessorial
        // shipments — a plain `{ not: 'AFN' }` drops NULL rows in SQL.
        AND: [
          { OR: [{ fulfillmentChannel: { not: 'AFN' } }, { fulfillmentChannel: null }] },
          { OR: [
            { label: { createdAt: { gte: start, lte: end } } },
            { shippedAt: { gte: start, lte: end } },
          ] },
        ],
      },
      select: {
        id: true,
        olmNumber: true,
        amazonOrderId: true,
        orderSource: true,
        shipCarrier: true,
        shipTracking: true,
        shipmentServiceLevel: true,
        shippedAt: true,
        label: {
          select: {
            trackingNumber: true,
            carrier: true,
            serviceCode: true,
            createdAt: true,
          },
        },
        // Per-package manual-ship tracking — one manifest row per package.
        packages: {
          select: { carrier: true, trackingNumber: true, sequence: true },
          orderBy: { sequence: 'asc' },
        },
      },
      orderBy: [
        { shippedAt: 'desc' },
        { olmNumber: 'desc' },
      ],
    }),
    prisma.salesOrder.findMany({
      where: {
        fulfillmentStatus: 'SHIPPED',
        shippedAt: { gte: start, lte: end },
      },
      select: {
        id: true,
        orderNumber: true,
        invoiceNumber: true,
        shipCarrier: true,
        shipTracking: true,
        shippedAt: true,
        customer: { select: { companyName: true } },
      },
      orderBy: { shippedAt: 'desc' },
    }),
    // Vendor Returns (RTV): one manifest row per purchased label piece — but only
    // once the RMA is actually marked shipped (or later).
    prisma.vendorReturnLabel.findMany({
      where: {
        voided: false,
        createdAt: { gte: start, lte: end },
        vendorRma: { status: { in: ['SHIPPED_AWAITING_CREDIT', 'CREDIT_RECEIVED'] } },
      },
      select: {
        id: true, carrier: true, serviceLabel: true, serviceCode: true, trackingNumber: true, createdAt: true,
        vendorRma: { select: { rmaNumber: true, vendor: { select: { name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    // FBA inbound shipments (SHIPPED) — one manifest row per box so every box's
    // tracking number gets its own row.
    prisma.fbaShipment.findMany({
      where: {
        status: 'SHIPPED',
        updatedAt: { gte: start, lte: end },
      },
      select: {
        id: true,
        shipmentNumber: true,
        name: true,
        shipmentConfirmationId: true,
        updatedAt: true,
        boxes: {
          select: { id: true, boxNumber: true, trackingNumber: true },
          orderBy: { boxNumber: 'asc' },
        },
      },
      orderBy: { updatedAt: 'desc' },
    }),
    // Repair orders — outbound (to vendor) + inbound (back to us) shipments.
    prisma.repairOrder.findMany({
      where: {
        updatedAt: { gte: start, lte: end },
        OR: [{ outboundTracking: { not: null } }, { inboundTracking: { not: null } }],
      },
      select: {
        orderNumber: true, updatedAt: true,
        outboundCarrier: true, outboundTracking: true, inboundCarrier: true, inboundTracking: true,
        vendor: { select: { companyName: true } },
      },
      orderBy: { updatedAt: 'desc' },
    }),
  ])

  // Per-box wholesale tracking: each piece of a multi-piece wholesale shipment is a
  // separate WHOLESALE ReturnLabel (linked by salesOrderId). Pull them so every box
  // gets its own manifest row (not just the master on SalesOrder.shipTracking).
  const wholesaleOrderIds = wholesaleOrders.map((o) => o.id)
  const wholesalePieces = wholesaleOrderIds.length > 0
    ? await prisma.returnLabel.findMany({
        where: { salesOrderId: { in: wholesaleOrderIds }, labelType: 'WHOLESALE', voided: false },
        select: { id: true, salesOrderId: true, trackingNumber: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      })
    : []
  const piecesByOrder = new Map<string, { id: string; trackingNumber: string }[]>()
  for (const p of wholesalePieces) {
    if (!p.salesOrderId || !p.trackingNumber) continue
    const list = piecesByOrder.get(p.salesOrderId) ?? []
    list.push({ id: p.id, trackingNumber: p.trackingNumber })
    piecesByOrder.set(p.salesOrderId, list)
  }

  const rows = [
    ...orders.flatMap((o) => {
      const source = (o.amazonOrderId?.startsWith('ACC-') ? 'accessorial' : 'marketplace') as 'marketplace' | 'accessorial'
      const base = {
        source,
        olmNumber: o.olmNumber,
        orderSource: o.orderSource,
        orderRef: null as string | null,
        customerName: null as string | null,
        serviceCode: o.label?.serviceCode || o.shipmentServiceLevel || null,
        shipDate: o.label?.createdAt || o.shippedAt || null,
      }
      // Manual multi-package ship → one row per package, with a piece suffix
      // (e.g. "114-…-7784268 1/2") on the order id when there's more than one.
      if (o.packages.length > 0) {
        const n = o.packages.length
        return o.packages.map((pkg) => {
          const carrier = resolveCarrier(pkg.carrier, pkg.trackingNumber)
          return {
            ...base,
            id: `${o.id}:${pkg.sequence}`,
            amazonOrderId: n > 1 ? `${o.amazonOrderId} ${pkg.sequence}/${n}` : o.amazonOrderId,
            carrier,
            carrierNorm: normalizeCarrier(carrier),
            trackingNumber: pkg.trackingNumber,
          }
        })
      }
      // Single tracking (bought label or legacy manual ship) → one row, as before.
      const tracking = o.label?.trackingNumber || o.shipTracking || null
      const carrier = resolveCarrier(o.label?.carrier || o.shipCarrier || null, tracking)
      return [{
        ...base,
        id: o.id,
        amazonOrderId: o.amazonOrderId,
        carrier,
        carrierNorm: normalizeCarrier(carrier),
        trackingNumber: tracking,
      }]
    }),
    ...wholesaleOrders.flatMap((so) => {
      const ref = so.invoiceNumber ?? so.orderNumber
      const pieces = piecesByOrder.get(so.id) ?? []
      // No per-piece labels on file (manual tracking / older orders) → single row
      // with the master tracking, preserving prior behavior.
      if (pieces.length === 0) {
        const carrier = resolveCarrier(so.shipCarrier, so.shipTracking)
        return [{
          id: so.id,
          source: 'wholesale' as const,
          olmNumber: null,
          amazonOrderId: null as string | null,
          orderSource: 'wholesale' as string,
          orderRef: ref,
          customerName: so.customer.companyName,
          carrier,
          carrierNorm: normalizeCarrier(carrier),
          serviceCode: null,
          shipDate: so.shippedAt,
          trackingNumber: so.shipTracking,
        }]
      }
      // One row per box so every tracking number appears on the manifest.
      return pieces.map((p, idx) => {
        const carrier = resolveCarrier(so.shipCarrier, p.trackingNumber)
        return {
          id: p.id,
          source: 'wholesale' as const,
          olmNumber: null,
          amazonOrderId: null as string | null,
          orderSource: 'wholesale' as string,
          orderRef: pieces.length > 1 ? `${ref} · Box ${idx + 1}` : ref,
          customerName: so.customer.companyName,
          carrier,
          carrierNorm: normalizeCarrier(carrier),
          serviceCode: null,
          shipDate: so.shippedAt,
          trackingNumber: p.trackingNumber,
        }
      })
    }),
    ...vendorLabels.map((l) => {
      const carrier = resolveCarrier(l.carrier === 'ups' ? 'UPS' : l.carrier === 'fedex' ? 'FedEx' : l.carrier, l.trackingNumber)
      return {
        id: l.id,
        source: 'vendorRMA' as const,
        olmNumber: null,
        amazonOrderId: null as string | null,
        orderSource: 'vendorRMA' as string,
        orderRef: l.vendorRma.rmaNumber,       // Order # = VRMA number
        customerName: l.vendorRma.vendor.name,
        carrier,
        carrierNorm: normalizeCarrier(carrier),
        serviceCode: l.serviceLabel ?? l.serviceCode ?? null,
        shipDate: l.createdAt,
        trackingNumber: l.trackingNumber,
      }
    }),
    ...fbaShipments.flatMap((s) => {
      const ref = s.shipmentNumber ?? s.name ?? s.shipmentConfirmationId ?? `FBA-${s.id.slice(-8)}`
      // One row per box that has a tracking number (so every tracking number gets
      // its own row). If none are captured yet, emit a single row so the shipment
      // still appears rather than one blank row per box.
      const tracked = s.boxes.filter((b) => b.trackingNumber)
      const boxRows = tracked.length > 0 ? tracked : [null]
      return boxRows.map((box) => {
        const tracking = box?.trackingNumber ?? null
        const carrier = resolveCarrier(null, tracking)
        return {
          id: box ? box.id : s.id,
          source: 'fba' as const,
          olmNumber: null,
          amazonOrderId: null as string | null,
          orderSource: 'fba' as string,
          orderRef: box && tracked.length > 1 ? `${ref} · Box ${box.boxNumber}` : ref,
          customerName: 'Amazon FBA',
          carrier,
          carrierNorm: normalizeCarrier(carrier),
          serviceCode: 'FBA Inbound',
          shipDate: s.updatedAt,
          trackingNumber: tracking,
        }
      })
    }),
    ...repairOrders.flatMap((r) => {
      const ref = `RO-${String(r.orderNumber).padStart(4, '0')}`
      const legs: { dir: string; carrier: string | null; tracking: string | null }[] = [
        { dir: 'Out → Vendor', carrier: r.outboundCarrier, tracking: r.outboundTracking },
        { dir: 'In → Us', carrier: r.inboundCarrier, tracking: r.inboundTracking },
      ]
      return legs.flatMap((leg) => {
        const nums = (leg.tracking ?? '').split(',').map(t => t.trim()).filter(Boolean)
        return nums.map((tn) => {
          const carrier = resolveCarrier(leg.carrier, tn)
          return {
            id: `${ref}:${tn}`,
            source: 'repair' as const,
            olmNumber: null,
            amazonOrderId: null as string | null,
            orderSource: 'repair' as string,
            orderRef: `${ref} · ${leg.dir}`,
            customerName: r.vendor.companyName,
            carrier,
            carrierNorm: normalizeCarrier(carrier),
            serviceCode: 'Repair',
            shipDate: r.updatedAt,
            trackingNumber: tn,
          }
        })
      })
    }),
  ].sort((a, b) => {
    const da = a.shipDate ? new Date(a.shipDate).getTime() : 0
    const db = b.shipDate ? new Date(b.shipDate).getTime() : 0
    return db - da
  })

  return NextResponse.json(rows)
}
