/**
 * DELETE /api/orders/[orderId]/unserialize
 * Removes all serial assignments from an order and reverts serials to IN_STOCK.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function DELETE(
  _req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: {
      serialAssignments: { include: { inventorySerial: { select: { id: true, status: true, locationId: true, productId: true, gradeId: true } } } },
      items: { select: { id: true } },
    },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

  if (order.workflowStatus !== 'AWAITING_VERIFICATION' && order.workflowStatus !== 'PROCESSING') {
    return NextResponse.json({ error: 'Can only unserialize orders in PROCESSING or AWAITING_VERIFICATION' }, { status: 409 })
  }

  if (order.serialAssignments.length === 0) {
    return NextResponse.json({ error: 'Order has no serial assignments' }, { status: 400 })
  }

  await prisma.$transaction(async tx => {
    for (const sa of order.serialAssignments) {
      // Revert to IN_STOCK if somehow marked SOLD (shouldn't happen for unshipped orders)
      if (sa.inventorySerial.status !== 'IN_STOCK') {
        await tx.inventorySerial.update({
          where: { id: sa.inventorySerialId },
          data: { status: 'IN_STOCK' },
        })
      }

      await tx.serialHistory.create({
        data: {
          inventorySerialId: sa.inventorySerialId,
          eventType: 'UNASSIGNED',
          orderId: params.orderId,
          locationId: sa.inventorySerial.locationId,
          userId: user.dbId,
          notes: `Unserialized from order ${order.amazonOrderId}`,
        },
      })
    }

    await tx.orderSerialAssignment.deleteMany({
      where: { orderId: params.orderId },
    })

    // Restore the sellable aggregate that `process` decremented when it reserved
    // these units (the long-standing bug: unserialize returned serials to stock
    // but never gave the count back, leaving units in-stock yet unsellable).
    const groups = new Map<string, { productId: string; locationId: string; gradeId: string | null; count: number }>()
    for (const sa of order.serialAssignments) {
      const s = sa.inventorySerial
      const key = `${s.productId}|${s.locationId}|${s.gradeId ?? 'NULL'}`
      const g = groups.get(key)
      if (g) g.count++
      else groups.set(key, { productId: s.productId, locationId: s.locationId, gradeId: s.gradeId, count: 1 })
    }
    for (const g of Array.from(groups.values())) {
      if (g.gradeId) {
        await tx.inventoryItem.upsert({
          where: { productId_locationId_gradeId: { productId: g.productId, locationId: g.locationId, gradeId: g.gradeId } },
          create: { productId: g.productId, locationId: g.locationId, gradeId: g.gradeId, qty: g.count },
          update: { qty: { increment: g.count } },
        })
      } else {
        const existing = await tx.inventoryItem.findFirst({ where: { productId: g.productId, locationId: g.locationId, gradeId: null } })
        if (existing) await tx.inventoryItem.update({ where: { id: existing.id }, data: { qty: { increment: g.count } } })
        else await tx.inventoryItem.create({ data: { productId: g.productId, locationId: g.locationId, gradeId: null, qty: g.count } })
      }
    }

    if (order.orderSource === 'backmarket') {
      for (const item of order.items) {
        await tx.orderItem.update({
          where: { id: item.id },
          data: { bmSerials: [] },
        })
      }
    }
  })

  return NextResponse.json({ success: true, removed: order.serialAssignments.length })
}
