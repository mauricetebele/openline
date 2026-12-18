import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { isRepairLockItem } from '@/lib/repair-lock'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const raw = req.nextUrl.searchParams.get('serials') ?? ''
  const locationId = req.nextUrl.searchParams.get('locationId')
  const warehouseId = req.nextUrl.searchParams.get('warehouseId')
  const poNumber = req.nextUrl.searchParams.get('poNumber')
  const status = req.nextUrl.searchParams.get('status')
  const vendorId = req.nextUrl.searchParams.get('vendorId')
  const sku = req.nextUrl.searchParams.get('sku')
  const grade = req.nextUrl.searchParams.get('grade')
  const vrma = req.nextUrl.searchParams.get('vrma')

  // Per-search result cap for filter / partial searches (default 500). Bounded
  // to protect against huge result sets (each row pulls its full serial history).
  const MAX_TAKE = 10000
  const limitParam = parseInt(req.nextUrl.searchParams.get('limit') ?? '', 10)
  const take = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, MAX_TAKE) : 500

  const requested = raw
    .split(/[\n,;]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .filter((s, i, arr) => arr.findIndex(x => x.toLowerCase() === s.toLowerCase()) === i)

  const hasFilter = locationId || warehouseId || poNumber || status || vendorId || sku || grade || vrma
  const isFilterSearch = !requested.length && hasFilter

  if (requested.length === 0 && !isFilterSearch) return NextResponse.json({ found: [], notFound: [] })
  if (requested.length > 1000) return NextResponse.json({ error: 'Maximum 1,000 serials per search' }, { status: 400 })

  // Build where clause: serial search, filter search, or both
  const where: Record<string, unknown> = {}
  // Match on serial number OR TRG ID (kept in an AND entry so it never collides
  // with the vendor OR below). Single term → partial match; multiple → exact.
  // A term entered as "TRG-XXXXX" is an explicit TRG lookup: strip the "TRG-"
  // prefix and match the remainder against TRG IDs only.
  const TRG_PREFIX = /^trg-/i
  const andClauses: Record<string, unknown>[] = []
  if (requested.length === 1) {
    const term = requested[0]
    if (TRG_PREFIX.test(term)) {
      andClauses.push({ trgId: { contains: term.replace(TRG_PREFIX, ''), mode: 'insensitive' } })
    } else {
      andClauses.push({ OR: [
        { serialNumber: { contains: term, mode: 'insensitive' } },
        { trgId: { contains: term, mode: 'insensitive' } },
      ] })
    }
  } else if (requested.length > 1) {
    const orAll = requested.flatMap(term =>
      TRG_PREFIX.test(term)
        ? [{ trgId: { equals: term.replace(TRG_PREFIX, ''), mode: 'insensitive' } }]
        : [
            { serialNumber: { equals: term, mode: 'insensitive' } },
            { trgId: { equals: term, mode: 'insensitive' } },
          ],
    )
    andClauses.push({ OR: orAll })
  }
  if (andClauses.length) where.AND = andClauses
  if (locationId) where.locationId = locationId
  else if (warehouseId) where.location = { warehouseId }
  if (status === 'IN_STOCK') where.status = 'IN_STOCK'
  else if (status === 'OUT_OF_STOCK') where.status = { not: 'IN_STOCK' }
  if (sku) where.product = { sku: { contains: sku, mode: 'insensitive' } }
  if (grade) where.grade = { grade }
  if (vendorId) {
    // Match serials with vendor via PO chain OR direct vendorId
    where.OR = [
      ...(Array.isArray(where.OR) ? where.OR : []),
      { vendorId },
      {
        receiptLine: {
          purchaseOrderLine: {
            purchaseOrder: { vendorId },
          },
        },
      },
    ]
  }
  if (poNumber) {
    where.receiptLine = {
      ...((where.receiptLine as Record<string, unknown>) ?? {}),
      purchaseOrderLine: {
        ...((where.receiptLine as Record<string, unknown>)?.purchaseOrderLine as Record<string, unknown> ?? {}),
        purchaseOrder: {
          ...(((where.receiptLine as Record<string, unknown>)?.purchaseOrderLine as Record<string, unknown>)?.purchaseOrder as Record<string, unknown> ?? {}),
          poNumber: { equals: parseInt(poNumber, 10) || -1 },
        },
      },
    }
  }

  const isPartialSearch = requested.length === 1
  const records = await prisma.inventorySerial.findMany({
    where,
    ...((isFilterSearch || isPartialSearch) ? { take } : {}),
    include: {
      product: { select: { id: true, sku: true, description: true, kitInstruction: { select: { instructions: true } } } },
      grade: { select: { grade: true } },
      location: {
        select: {
          name: true,
          warehouse: { select: { id: true, name: true } },
        },
      },
      vendor: { select: { id: true, name: true } },
      receiptLine: {
        include: {
          purchaseOrderLine: {
            include: {
              purchaseOrder: {
                include: { vendor: { select: { id: true, name: true } } },
              },
            },
          },
        },
      },
      history: {
        orderBy: { createdAt: 'desc' },
      },
      repairOrderItems: {
        orderBy: { createdAt: 'desc' },
        select: { receivedAt: true, repairOrder: { select: { id: true, orderNumber: true, status: true } } },
      },
    },
  })

  // A requested term counts as "found" if it matched a serial number OR a TRG ID.
  const foundSerials = new Set<string>()
  for (const r of records) {
    foundSerials.add(r.serialNumber.toLowerCase())
    if (r.trgId) foundSerials.add(r.trgId.toLowerCase())
  }
  // For partial (single-serial) search, don't report "not found" — results are contains-matches
  const notFound = requested.length > 1
    ? requested.filter(s => {
        const lower = s.toLowerCase()
        // A "TRG-XXXXX" term matches the stored TRG ID "XXXXX".
        const stripped = lower.replace(/^trg-/, '')
        return !foundSerials.has(lower) && !foundSerials.has(stripped)
      })
    : []

  // Look up VRMA associations for all found serials
  const allSerialNumbers = records.map(r => r.serialNumber)
  const vrmaSerials = allSerialNumbers.length > 0
    ? await prisma.vendorRMASerial.findMany({
        where: { serialNumber: { in: allSerialNumbers } },
        select: { serialNumber: true, scannedOutAt: true, rmaItem: { select: { rma: { select: { rmaNumber: true } } } } },
      })
    : []

  // Group VRMA serials by serial number
  const vrmaGrouped = new Map<string, typeof vrmaSerials>()
  for (const v of vrmaSerials) {
    const arr = vrmaGrouped.get(v.serialNumber) ?? []
    arr.push(v)
    vrmaGrouped.set(v.serialNumber, arr)
  }

  // Resolve active VRMA for a serial, accounting for re-receipt after shipment
  function getActiveVrma(serialNumber: string, history: typeof records[0]['history']): string | null {
    const vrmas = vrmaGrouped.get(serialNumber)
    if (!vrmas?.length) return null

    // If any VRMA hasn't been scanned out yet, it's active
    const pending = vrmas.find(v => !v.scannedOutAt)
    if (pending) return pending.rmaItem.rma.rmaNumber

    // All VRMAs shipped — check if serial was re-received after the most recent one
    const latest = vrmas.sort((a, b) =>
      (b.scannedOutAt?.getTime() ?? 0) - (a.scannedOutAt?.getTime() ?? 0)
    )[0]

    const latestReceipt = history.find(h => h.eventType === 'PO_RECEIPT')
    if (latestReceipt && latest.scannedOutAt && latestReceipt.createdAt > latest.scannedOutAt) {
      return null // Re-received on a new PO after VRMA shipped
    }

    return latest.rmaItem.rma.rmaNumber
  }

  let found = records.map(r => {
    const pol = r.receiptLine?.purchaseOrderLine
    const po  = pol?.purchaseOrder
    const lastHistory = r.history[0] ?? null
    const lastMovement = r.history.find(h => h.eventType !== 'BIN_ASSIGNED' && h.eventType !== 'NOTE_ADDED') ?? null
    // Repair Order # — only when the unit is currently IN STOCK, and showing the
    // most recent repair order it's on (ignoring cancelled ones).
    // Out at the repair vendor and not yet received back through its repair
    // order's Receive Units (same definition as the movement lock in
    // src/lib/repair-lock.ts). Independent of serial status.
    const lockItem = r.repairOrderItems.find(isRepairLockItem) ?? null
    const roItem = lockItem ?? (r.status === 'IN_STOCK'
      ? r.repairOrderItems.find(it => it.repairOrder.status !== 'CANCELLED') ?? null
      : null)
    return {
      id:            r.id,
      serialNumber:  r.serialNumber,
      status:        r.status,
      productId:     r.product.id,
      sku:           r.product.sku,
      description:   r.product.description,
      vendorId:      po?.vendor.id ?? r.vendor?.id ?? null,
      vendor:        po?.vendor.name ?? r.vendor?.name ?? null,
      lastEventType: lastHistory?.eventType ?? null,
      lastEventDate: lastHistory?.createdAt ?? null,
      lastMovementType: lastMovement?.eventType ?? null,
      lastMovementDate: lastMovement?.createdAt ?? null,
      location:      r.location ? `${r.location.warehouse.name} / ${r.location.name}` : null,
      locationId:    r.locationId,
      warehouseId:   r.location?.warehouse?.id ?? null,
      poNumber:      po ? String(po.poNumber) : null,
      cost:          pol?.unitCost != null ? Number(pol.unitCost) : (r.unitCost != null ? Number(r.unitCost) : null),
      grade:         r.grade?.grade ?? null,
      note:          r.note ?? null,
      binLocation:   r.binLocation ?? null,
      unlockCode:    r.unlockCode ?? null,
      trgId:         r.trgId ?? null,
      batteryHealthPct: r.batteryHealthPct ?? null,
      vrma:          getActiveVrma(r.serialNumber, r.history),
      repairOrderId:     roItem?.repairOrder.id ?? null,
      repairOrderNumber: roItem ? `RO-${String(roItem.repairOrder.orderNumber).padStart(4, '0')}` : null,
      atRepairVendor:    lockItem != null,
      kitInstructions:   r.product.kitInstruction?.instructions ?? null,
    }
  })

  // Apply VRMA filter
  if (vrma === 'on_vrma') found = found.filter(r => r.vrma != null)
  else if (vrma === 'not_on_vrma') found = found.filter(r => r.vrma == null)

  return NextResponse.json({ found, notFound })
}

/** POST handler — accepts { serials: string[] } in JSON body (used by manual-add validation) */
export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: { serials?: string[] }
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const requested = (body.serials ?? [])
    .map(s => s.trim())
    .filter(Boolean)
    .filter((s, i, arr) => arr.findIndex(x => x.toLowerCase() === s.toLowerCase()) === i)

  if (requested.length === 0) return NextResponse.json({ found: [], notFound: [] })
  if (requested.length > 1000) return NextResponse.json({ error: 'Maximum 1,000 serials per search' }, { status: 400 })

  const records = await prisma.inventorySerial.findMany({
    where: { serialNumber: { in: requested, mode: 'insensitive' } },
    include: {
      product: { select: { sku: true, description: true } },
      location: {
        select: {
          name: true,
          warehouse: { select: { name: true } },
        },
      },
    },
  })

  const foundSerials = new Set(records.map(r => r.serialNumber.toLowerCase()))
  const notFound = requested.filter(s => !foundSerials.has(s.toLowerCase()))

  const found = records.map(r => ({
    id:           r.id,
    serialNumber: r.serialNumber,
    status:       r.status,
    sku:          r.product.sku,
    description:  r.product.description,
    location:     r.location ? `${r.location.warehouse.name} / ${r.location.name}` : null,
  }))

  return NextResponse.json({ found, notFound })
}
