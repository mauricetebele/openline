import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { repairLockGuard } from '@/lib/repair-lock'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

const TRANSITIONS: Record<string, string> = {
  AWAITING_VENDOR_APPROVAL: 'APPROVED_TO_RETURN',
  APPROVED_TO_RETURN:       'SHIPPED_AWAITING_CREDIT',
  SHIPPED_AWAITING_CREDIT:  'CREDIT_RECEIVED',
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { newStatus, vendorApprovalNumber, carrier, trackingNumber } = body
  // Accept one or many (carrier, tracking) pairs — a multi-box return can use
  // different carriers. Align carriers[] with trackingNumbers[]; drop empty rows.
  const rawTrackings: string[] = Array.isArray(body.trackingNumbers)
    ? body.trackingNumbers
    : (trackingNumber ? [trackingNumber] : [])
  const rawCarriers: string[] = Array.isArray(body.carriers)
    ? body.carriers
    : (carrier ? [carrier] : [])
  const entries = rawTrackings
    .map((t: unknown, i: number) => ({
      tracking: String(t).trim(),
      carrier: String(rawCarriers[i] ?? rawCarriers[0] ?? carrier ?? '').trim(),
    }))
    .filter((e: { tracking: string }) => e.tracking)
  const trackings = entries.map(e => e.tracking)
  const carriers = entries.map(e => e.carrier || entries[0]?.carrier || '')
  const primaryTracking = trackings[0] ?? ''
  const primaryCarrier = carriers[0] ?? ''

  const rma = await prisma.vendorRMA.findUnique({
    where: { id: params.id },
    include: { items: { include: { serials: true } } },
  })
  if (!rma) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (TRANSITIONS[rma.status] !== newStatus) {
    return NextResponse.json({ error: 'Invalid status transition' }, { status: 400 })
  }

  if (newStatus === 'APPROVED_TO_RETURN' && !vendorApprovalNumber?.trim()) {
    return NextResponse.json({ error: 'Vendor RMA approval number is required' }, { status: 400 })
  }
  if (newStatus === 'SHIPPED_AWAITING_CREDIT') {
    if (!primaryCarrier) return NextResponse.json({ error: 'Carrier is required' }, { status: 400 })
    if (trackings.length === 0) return NextResponse.json({ error: 'At least one tracking number is required' }, { status: 400 })

    // All serials must be scanned out before shipping
    const allSerials = rma.items.flatMap(i => i.serials)
    const unscanned = allSerials.filter(s => !s.scannedOutAt)
    if (allSerials.length > 0 && unscanned.length > 0) {
      return NextResponse.json(
        { error: `All serials must be scanned out before marking as shipped (${unscanned.length} of ${allSerials.length} not scanned)` },
        { status: 400 },
      )
    }
  }

  // ── When shipping: mark serials as RETURNED and decrement inventory ──
  if (newStatus === 'SHIPPED_AWAITING_CREDIT') {
    const allSerials = rma.items.flatMap((item) =>
      item.serials.map((s) => ({ ...s, productId: item.productId }))
    )
    const serialNumbers = allSerials.map(s => s.serialNumber)
    const productIds = [...new Set(allSerials.map(s => s.productId))]

    // Batch-fetch all inventory serials in one query instead of N queries
    const invSerials = serialNumbers.length > 0
      ? await prisma.inventorySerial.findMany({
          where: { serialNumber: { in: serialNumbers }, productId: { in: productIds } },
          select: { id: true, serialNumber: true, productId: true, locationId: true, gradeId: true },
        })
      : []

    // Build lookup: serialNumber+productId → inventorySerial
    const invMap = new Map<string, typeof invSerials[number]>()
    for (const inv of invSerials) invMap.set(`${inv.serialNumber}::${inv.productId}`, inv)

    // Aggregate inventory decrements: (productId, locationId, gradeId) → count
    const decrements = new Map<string, { productId: string; locationId: string; gradeId: string | null; count: number }>()
    const matchedSerials: { rmaSerial: typeof allSerials[number]; inv: typeof invSerials[number] }[] = []

    for (const s of allSerials) {
      const inv = invMap.get(`${s.serialNumber}::${s.productId}`)
      if (!inv) continue
      matchedSerials.push({ rmaSerial: s, inv })
      const key = `${s.productId}::${inv.locationId}::${inv.gradeId ?? ''}`
      const existing = decrements.get(key)
      if (existing) existing.count++
      else decrements.set(key, { productId: s.productId, locationId: inv.locationId, gradeId: inv.gradeId, count: 1 })
    }

    // Serials out at a repair vendor can't ship on a vendor RMA until received back.
    const repairBlocked = await repairLockGuard(prisma, matchedSerials.map(m => m.inv.id))
    if (repairBlocked) return repairBlocked

    const historyNote = `Vendor RMA ${rma.rmaNumber} shipped — ${entries.map(e => `${e.carrier} ${e.tracking}`).join(', ')}`

    await prisma.$transaction(async (tx) => {
      // 1. Update RMA status
      await tx.vendorRMA.update({
        where: { id: params.id },
        data: { status: newStatus, carrier: primaryCarrier, carriers, trackingNumber: primaryTracking, trackingNumbers: trackings },
      })

      // 2. Bulk mark matched serials as OUT_OF_STOCK
      if (matchedSerials.length > 0) {
        await tx.inventorySerial.updateMany({
          where: { id: { in: matchedSerials.map(m => m.inv.id) } },
          data: { status: 'OUT_OF_STOCK' },
        })
      }

      // 3. Batch decrement inventory (one query per unique product/location/grade combo)
      for (const dec of decrements.values()) {
        await tx.inventoryItem.updateMany({
          where: { productId: dec.productId, locationId: dec.locationId, gradeId: dec.gradeId },
          data: { qty: { decrement: dec.count } },
        })
      }

      // 4. Bulk create serial history entries
      if (matchedSerials.length > 0) {
        await tx.serialHistory.createMany({
          data: matchedSerials.map(m => ({
            inventorySerialId: m.inv.id,
            eventType: 'VENDOR_RMA_SHIPPED',
            locationId: m.inv.locationId,
            userId: user.dbId,
            notes: historyNote,
          })),
        })
      }

      // 5. Decrement qty for non-serializable items
      for (const item of rma.items) {
        if (item.serials.length === 0 && item.quantity > 0) {
          await tx.inventoryItem.updateMany({
            where: { productId: item.productId },
            data: { qty: { decrement: item.quantity } },
          })
        }
      }
    })
  } else {
    // Other transitions: just update the RMA
    await prisma.vendorRMA.update({
      where: { id: params.id },
      data: {
        status: newStatus,
        ...(vendorApprovalNumber && { vendorApprovalNumber: vendorApprovalNumber.trim() }),
        ...(carrier && { carrier: carrier.trim() }),
        ...(trackingNumber && { trackingNumber: trackingNumber.trim() }),
      },
    })
  }

  const updated = await prisma.vendorRMA.findUnique({
    where: { id: params.id },
    include: {
      vendor: { select: { id: true, vendorNumber: true, name: true } },
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          product: { select: { id: true, sku: true, description: true, isSerializable: true } },
          serials: { orderBy: { createdAt: 'asc' } },
        },
      },
    },
  })

  return NextResponse.json(updated)
}
