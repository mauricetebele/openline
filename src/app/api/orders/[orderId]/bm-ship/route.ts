/**
 * POST /api/orders/[orderId]/bm-ship
 *
 * Ships a BackMarket order by calling the BM API:
 *   POST /ws/orders/{order_id} with:
 *   { order_id, new_state: 1, sku, serial_number, tracking_number, shipper }
 *
 * Per BM support (April 2026):
 *  - Use `serial_number` field for non-smartphones (all our products)
 *  - Use `imei` field ONLY for smartphones (max 15 chars)
 *  - Use `new_state: 1` (not 3)
 *  - Include serial + tracking in ONE call to /ws/orders/{order_id}
 *  - Do NOT use /ws/orderlines/{id} for serial — use order-level endpoint
 *
 * Body (optional):
 *   { carrier?: string, tracking?: string }
 *   When provided, uses these instead of requiring a ShipStation label.
 *
 * Prerequisites:
 *  - Order must be BackMarket (orderSource === 'backmarket')
 *  - Must have tracking: either from body or from a saved label
 *  - All order items must have bmSerials filled (one per unit)
 *
 * On success, updates workflowStatus → SHIPPED.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { findRepairLocksBySerialNumber, repairLockResponse } from '@/lib/repair-lock'
import { decrypt } from '@/lib/crypto'
import { BackMarketClient } from '@/lib/backmarket/client'

export const dynamic = 'force-dynamic'

/** Map carrier codes to clean names BackMarket recognizes */
const CARRIER_NAME_MAP: Record<string, string> = {
  stamps_com:       'USPS',
  usps:             'USPS',
  ups:              'UPS',
  ups_walleted:     'UPS',
  ups_direct:       'UPS',
  fedex:            'FedEx',
  fedex_direct:     'FedEx',
  dhl_express:      'DHL',
  dhl_ecommerce:    'DHL',
  ontrac:           'OnTrac',
  amazon_buy_shipping: 'Amazon',
}
function carrierDisplayName(code: string | null | undefined): string | undefined {
  if (!code) return undefined
  const key = code.toLowerCase()
  if (CARRIER_NAME_MAP[key]) return CARRIER_NAME_MAP[key]
  // Prefix fallback so no unmapped variant (e.g. a new "ups_*"/"fedex_*" code)
  // ever ships a raw code to BackMarket — it must be a name BM recognizes.
  if (/ups/.test(key)) return 'UPS'
  if (/fedex/.test(key)) return 'FedEx'
  if (/usps|stamps|endicia/.test(key)) return 'USPS'
  if (/dhl/.test(key)) return 'DHL'
  if (/ontrac/.test(key)) return 'OnTrac'
  return code
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { orderId } = await params

  let order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      items: true,
      label: { select: { trackingNumber: true, carrier: true } },
    },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (order.orderSource !== 'backmarket') {
    return NextResponse.json({ error: 'Not a BackMarket order' }, { status: 400 })
  }

  // Accept manual carrier/tracking/cost + optional inline serial assignments from body
  const body = await req.json().catch(() => ({})) as {
    carrier?: string
    tracking?: string
    shippingCost?: number
    assignments?: Array<{ orderItemId: string; serials: string[] }>
  }
  const manualTracking = body.tracking?.trim()
  const manualCarrier  = body.carrier?.trim()

  // If inline assignments provided, save bmSerials on each OrderItem before proceeding
  if (body.assignments && body.assignments.length > 0) {
    const inlineLocks = await findRepairLocksBySerialNumber(prisma, body.assignments.flatMap(a => a.serials ?? []))
    if (inlineLocks.size > 0) return repairLockResponse(inlineLocks)
    await prisma.$transaction(
      body.assignments.map(a =>
        prisma.orderItem.update({
          where: { id: a.orderItemId },
          data: { bmSerials: a.serials },
        }),
      ),
    )
    // Refresh order items so serial checks below see the updated bmSerials
    const refreshed = await prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true, label: { select: { trackingNumber: true, carrier: true } } },
    })
    if (refreshed) {
      order = refreshed
    }
  }

  const trackingNumber = manualTracking || order.label?.trackingNumber || order.shipTracking
  if (!trackingNumber) {
    return NextResponse.json({ error: 'No tracking number — provide carrier + tracking or purchase a label first' }, { status: 400 })
  }
  const shipper = manualCarrier
    ? carrierDisplayName(manualCarrier)
    : carrierDisplayName(order.label?.carrier) ?? order.shipCarrier

  // Verify all items have serials
  const missingSerials = order.items.filter(
    i => (i.bmSerials?.length ?? 0) < i.quantityOrdered,
  )
  if (missingSerials.length > 0) {
    const names = missingSerials.map(i => i.title ?? i.sellerSku ?? i.id).join(', ')
    return NextResponse.json({
      error: `Missing serial numbers for: ${names}`,
    }, { status: 400 })
  }

  // Serials out at a repair vendor can't be shipped until received back. Checked
  // before any BackMarket API call so nothing is pushed for a blocked unit.
  {
    const repairLocks = await findRepairLocksBySerialNumber(prisma, order.items.flatMap(i => i.bmSerials ?? []))
    if (repairLocks.size > 0) return repairLockResponse(repairLocks)
  }

  const bmOrderId = order.amazonOrderId

  try {
    // Replacement orders are synthetic — BackMarket has no record of them, so
    // skip ALL BackMarket API communication (credentials, order fetch, ship
    // push). The local inventory / serial / ship-status updates below still run.
    if (!order.isReplacement) {
      // Load BackMarket credentials
      const credential = await prisma.backMarketCredential.findFirst({
        where: { isActive: true },
        select: { apiKeyEnc: true },
      })
      if (!credential) {
        return NextResponse.json({ error: 'No active BackMarket credentials' }, { status: 400 })
      }
      const client = new BackMarketClient(decrypt(credential.apiKeyEnc))

      // Ship via POST /ws/orders/{order_id} — one call per orderline SKU
      // Per BM support: use serial_number (not imei) for non-smartphones,
      // new_state: 1, and include serial + tracking in the same payload.

      // Fetch order from BackMarket to get the original listing SKUs.
      // Users may change sellerSku locally (SKU swap), but BM still
      // expects the original listing SKU.
      const bmOrder = await client.get<{ orderlines?: Array<{ id?: number | string; listing?: string }> }>(`/orders/${bmOrderId}`)
      const bmSkuByLineId = new Map<string, string>()
      for (const line of bmOrder.orderlines ?? []) {
        if (line.id && line.listing) bmSkuByLineId.set(String(line.id), line.listing)
      }

      for (const item of order.items) {
        const sku = bmSkuByLineId.get(item.orderItemId) ?? item.sellerSku
        if (!sku) {
          console.warn(`[bm-ship] Skipping item ${item.id} — no SKU`)
          continue
        }

        const serialNumber = (item.bmSerials ?? []).join(',')

        console.log(
          '[bm-ship] order=%s sku=%s (local=%s) tracking=%s shipper=%s serial_number=%s',
          bmOrderId, sku, item.sellerSku, trackingNumber, shipper, serialNumber,
        )

        const shipResponse = await client.post(`/orders/${bmOrderId}`, {
          order_id:        bmOrderId,
          new_state:       3,
          sku,
          tracking_number: trackingNumber,
          ...(shipper ? { shipper } : {}),
          ...(serialNumber ? { serial_number: serialNumber } : {}),
        })
        console.log('[bm-ship] response:', JSON.stringify(shipResponse))
      }
    }

    // Collect all serial numbers from bmSerials across items
    const allBmSerials = order.items.flatMap(i => (i.bmSerials ?? []).map(s => s.trim())).filter(Boolean)

    // Load reservations so we can decrement inventory qty on ship
    const reservations = await prisma.orderInventoryReservation.findMany({
      where: { orderId },
    })

    // Mark inventory serials as OUT_OF_STOCK, decrement qty, create assignments
    await prisma.$transaction(async (tx) => {
      // Decrement inventory qty for each reservation
      for (const r of reservations) {
        if (r.gradeId) {
          await tx.inventoryItem.update({
            where: { productId_locationId_gradeId: { productId: r.productId, locationId: r.locationId, gradeId: r.gradeId } },
            data: { qty: { decrement: r.qtyReserved } },
          })
        } else {
          const inv = await tx.inventoryItem.findFirst({
            where: { productId: r.productId, locationId: r.locationId, gradeId: null },
          })
          if (inv) {
            await tx.inventoryItem.update({
              where: { id: inv.id },
              data: { qty: { decrement: r.qtyReserved } },
            })
          }
        }
      }

      // Mark serials OUT_OF_STOCK + create assignment records
      if (allBmSerials.length > 0) {
        const inventorySerials = await tx.inventorySerial.findMany({
          where: { serialNumber: { in: allBmSerials } },
          select: { id: true, serialNumber: true, status: true },
        })
        const serialMap = new Map(inventorySerials.map(s => [s.serialNumber, s]))

        for (const item of order.items) {
          for (const sn of (item.bmSerials ?? [])) {
            const serial = serialMap.get(sn.trim())
            if (!serial) continue
            if (serial.status === 'IN_STOCK') {
              await tx.inventorySerial.update({
                where: { id: serial.id },
                data: { status: 'OUT_OF_STOCK' },
              })
            }
            const existing = await tx.orderSerialAssignment.findFirst({
              where: { orderId, inventorySerialId: serial.id },
            })
            if (!existing) {
              await tx.orderSerialAssignment.create({
                data: {
                  orderId,
                  orderItemId: item.id,
                  inventorySerialId: serial.id,
                },
              })
            }
          }
        }
      }

      // Delete reservations after decrementing
      await tx.orderInventoryReservation.deleteMany({ where: { orderId } })
    })

    // Mark order as shipped locally + save carrier/tracking + optional shipping cost
    await prisma.order.update({
      where: { id: orderId },
      data: {
        workflowStatus: 'SHIPPED',
        orderStatus:    'Shipped',
        shipCarrier:    shipper ?? null,
        shipTracking:   trackingNumber,
        shippedAt:      new Date(),
        ...(body.shippingCost != null && body.shippingCost > 0 ? { manualShipCost: body.shippingCost } : {}),
      },
    })

    return NextResponse.json({ shipped: true, bmOrderId, trackingNumber })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[bm-ship] Failed for order ${bmOrderId}:`, message)
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
