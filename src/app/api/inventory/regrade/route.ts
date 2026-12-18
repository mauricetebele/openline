/**
 * POST /api/inventory/regrade
 * Change the grade of inventory units.
 *
 * Two modes:
 *
 * type "serial" — for serializable products:
 *   { type: "serial", serialIds: string[], toGradeId: string | null }
 *   For each serial: updates gradeId, adjusts InventoryItem counts.
 *
 * type "item" — for non-serializable products:
 *   { type: "item", productId: string, locationId: string, fromGradeId: string | null, toGradeId: string | null, qty: number }
 *   Moves qty from fromGrade's InventoryItem to toGrade's InventoryItem.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { repairLockGuard } from '@/lib/repair-lock'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()

  // ── Serial-based regrade ────────────────────────────────────────────────────
  if (body.type === 'serial') {
    const { serialIds, toGradeId } = body as { serialIds: string[]; toGradeId: string | null }

    if (!Array.isArray(serialIds) || serialIds.length === 0) {
      return NextResponse.json({ error: 'serialIds array is required' }, { status: 400 })
    }

    // Validate destination grade exists (if provided)
    if (toGradeId) {
      const gradeExists = await prisma.grade.findUnique({ where: { id: toGradeId } })
      if (!gradeExists) return NextResponse.json({ error: 'Target grade not found' }, { status: 404 })
    }

    // Load serials with current grade/location
    const serials = await prisma.inventorySerial.findMany({
      where: { id: { in: serialIds } },
      select: { id: true, productId: true, locationId: true, gradeId: true },
    })

    if (serials.length !== serialIds.length) {
      return NextResponse.json({ error: 'One or more serials not found' }, { status: 404 })
    }

    // Filter out serials that are already the target grade
    const toRegrade = serials.filter(s => s.gradeId !== toGradeId)
    if (toRegrade.length === 0) {
      return NextResponse.json({ error: 'All selected serials already have the target grade' }, { status: 400 })
    }

    // Serials out at a repair vendor can't be regraded until received back.
    const repairBlocked = await repairLockGuard(prisma, toRegrade.map(s => s.id))
    if (repairBlocked) return repairBlocked

    // Group serials by (productId, locationId, fromGradeId) for batched inventory adjustments
    const groups = new Map<string, { productId: string; locationId: string; fromGradeId: string | null; count: number }>()
    for (const serial of toRegrade) {
      const key = `${serial.productId}|${serial.locationId}|${serial.gradeId ?? 'NULL'}`
      const existing = groups.get(key)
      if (existing) {
        existing.count++
      } else {
        groups.set(key, { productId: serial.productId, locationId: serial.locationId, fromGradeId: serial.gradeId, count: 1 })
      }
    }

    await prisma.$transaction(async tx => {
      // 1. Bulk update all serials to the new grade in one query
      await tx.inventorySerial.updateMany({
        where: { id: { in: toRegrade.map(s => s.id) } },
        data: { gradeId: toGradeId ?? null },
      })

      // 2. Adjust inventory items per group (not per serial)
      for (const group of groups.values()) {
        // Decrement from-grade
        await tx.inventoryItem.updateMany({
          where: {
            productId:  group.productId,
            locationId: group.locationId,
            gradeId:    group.fromGradeId,
            qty:        { gt: 0 },
          },
          data: { qty: { decrement: group.count } },
        })

        // Upsert to-grade
        const toGrade = toGradeId ?? null
        if (toGrade) {
          await tx.inventoryItem.upsert({
            where:  { productId_locationId_gradeId: { productId: group.productId, locationId: group.locationId, gradeId: toGrade } },
            create: { productId: group.productId, locationId: group.locationId, gradeId: toGrade, qty: group.count },
            update: { qty: { increment: group.count } },
          })
        } else {
          const existingInv = await tx.inventoryItem.findFirst({
            where: { productId: group.productId, locationId: group.locationId, gradeId: null },
          })
          if (existingInv) {
            await tx.inventoryItem.update({ where: { id: existingInv.id }, data: { qty: { increment: group.count } } })
          } else {
            await tx.inventoryItem.create({ data: { productId: group.productId, locationId: group.locationId, gradeId: null, qty: group.count } })
          }
        }
      }
    })

    return NextResponse.json({ regraded: toRegrade.length })
  }

  // ── Item-based regrade (non-serializable) ───────────────────────────────────
  if (body.type === 'item') {
    const { productId, locationId, fromGradeId, toGradeId, qty } = body as {
      productId:   string
      locationId:  string
      fromGradeId: string | null
      toGradeId:   string | null
      qty:         number
    }

    if (!productId || !locationId) {
      return NextResponse.json({ error: 'productId and locationId are required' }, { status: 400 })
    }
    if (!qty || qty < 1) {
      return NextResponse.json({ error: 'qty must be at least 1' }, { status: 400 })
    }
    if (fromGradeId === toGradeId) {
      return NextResponse.json({ error: 'fromGradeId and toGradeId must be different' }, { status: 400 })
    }

    // Check source item has enough stock
    const sourceItem = fromGradeId
      ? await prisma.inventoryItem.findUnique({
          where: { productId_locationId_gradeId: { productId, locationId, gradeId: fromGradeId } },
        })
      : await prisma.inventoryItem.findFirst({
          where: { productId, locationId, gradeId: null },
        })
    if (!sourceItem || sourceItem.qty < qty) {
      return NextResponse.json(
        { error: `Insufficient stock — available: ${sourceItem?.qty ?? 0}` },
        { status: 409 },
      )
    }

    await prisma.$transaction(async tx => {
      // Decrement source (use id since we already found it)
      await tx.inventoryItem.update({
        where: { id: sourceItem.id },
        data:  { qty: { decrement: qty } },
      })

      // Upsert destination
      if (toGradeId) {
        await tx.inventoryItem.upsert({
          where:  { productId_locationId_gradeId: { productId, locationId, gradeId: toGradeId } },
          create: { productId, locationId, gradeId: toGradeId, qty },
          update: { qty: { increment: qty } },
        })
      } else {
        const existingDest = await tx.inventoryItem.findFirst({
          where: { productId, locationId, gradeId: null },
        })
        if (existingDest) {
          await tx.inventoryItem.update({ where: { id: existingDest.id }, data: { qty: { increment: qty } } })
        } else {
          await tx.inventoryItem.create({ data: { productId, locationId, gradeId: null, qty } })
        }
      }
    })

    return NextResponse.json({ regraded: qty })
  }

  return NextResponse.json({ error: 'Invalid type — must be "serial" or "item"' }, { status: 400 })
}
