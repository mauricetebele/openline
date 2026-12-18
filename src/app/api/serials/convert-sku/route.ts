import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { repairLockGuard } from '@/lib/repair-lock'

// Converting a large selection runs several writes; give the function room so it
// doesn't get killed mid-transaction and return an empty (non-JSON) 500 body.
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { serialIds, toProductId } = body as { serialIds: string[]; toProductId: string }

  if (!Array.isArray(serialIds) || serialIds.length === 0) {
    return NextResponse.json({ error: 'serialIds array is required' }, { status: 400 })
  }
  if (!toProductId) {
    return NextResponse.json({ error: 'toProductId is required' }, { status: 400 })
  }

  // Validate target product exists and is serializable
  const targetProduct = await prisma.product.findUnique({ where: { id: toProductId } })
  if (!targetProduct) {
    return NextResponse.json({ error: 'Target product not found' }, { status: 404 })
  }
  if (!targetProduct.isSerializable) {
    return NextResponse.json({ error: 'Target product is not serializable' }, { status: 400 })
  }

  // Load the serials
  const serials = await prisma.inventorySerial.findMany({
    where: { id: { in: serialIds } },
    select: { id: true, serialNumber: true, productId: true, locationId: true, gradeId: true, status: true },
  })

  if (serials.length !== serialIds.length) {
    return NextResponse.json({ error: 'One or more serial numbers not found' }, { status: 404 })
  }

  // Reject any out-of-stock serials
  const oosSerials = serials.filter(s => s.status !== 'IN_STOCK')
  if (oosSerials.length > 0) {
    const sns = oosSerials.map(s => s.serialNumber).join(', ')
    return NextResponse.json(
      { error: `The following serials are out of stock and cannot be converted: ${sns}` },
      { status: 400 },
    )
  }

  // Serials out at a repair vendor can't be converted until received back.
  const repairBlocked = await repairLockGuard(prisma, serials.map(s => s.id))
  if (repairBlocked) return repairBlocked

  // Skip serials already on the target product
  const toConvert = serials.filter(s => s.productId !== toProductId)
  if (toConvert.length === 0) {
    return NextResponse.json({ error: 'All selected serials are already on that SKU' }, { status: 400 })
  }

  // Check for serial number conflicts on the target product
  const snList      = toConvert.map(s => s.serialNumber)
  const conflicts   = await prisma.inventorySerial.findMany({
    where: { productId: toProductId, serialNumber: { in: snList } },
    select: { serialNumber: true },
  })
  if (conflicts.length > 0) {
    const dupes = conflicts.map(c => c.serialNumber).join(', ')
    return NextResponse.json(
      { error: `These serial numbers already exist under the target SKU: ${dupes}` },
      { status: 409 },
    )
  }

  // Group inventory moves so the transaction is a handful of batched queries
  // instead of ~4 round-trips per serial (which, for large selections, blew past
  // the default 5s interactive-transaction limit and failed the whole request).
  // Source decrements key on (fromProduct, location, grade); destination
  // increments key on (location, grade) since the product is always toProductId.
  const decGroups = new Map<string, { productId: string; locationId: string; gradeId: string | null; count: number }>()
  const incGroups = new Map<string, { locationId: string; gradeId: string | null; count: number }>()
  for (const s of toConvert) {
    const dk = `${s.productId}|${s.locationId}|${s.gradeId ?? ''}`
    const d = decGroups.get(dk)
    if (d) d.count++
    else decGroups.set(dk, { productId: s.productId, locationId: s.locationId, gradeId: s.gradeId ?? null, count: 1 })

    const ik = `${s.locationId}|${s.gradeId ?? ''}`
    const inc = incGroups.get(ik)
    if (inc) inc.count++
    else incGroups.set(ik, { locationId: s.locationId, gradeId: s.gradeId ?? null, count: 1 })
  }

  try {
    await prisma.$transaction(async (tx) => {
      // 1. Move every serial to the target product in one statement.
      await tx.inventorySerial.updateMany({
        where: { id: { in: toConvert.map(s => s.id) } },
        data:  { productId: toProductId },
      })

      // 2. One SKU_CONVERSION history row per serial, batched.
      await tx.serialHistory.createMany({
        data: toConvert.map(s => ({
          inventorySerialId: s.id,
          eventType:         'SKU_CONVERSION' as const,
          fromProductId:     s.productId,
          toProductId,
          locationId:        s.locationId,
          userId:            user.dbId,
        })),
      })

      // 3. Decrement source inventory counts, one statement per group.
      for (const g of decGroups.values()) {
        await tx.inventoryItem.updateMany({
          where: { productId: g.productId, locationId: g.locationId, gradeId: g.gradeId, qty: { gte: g.count } },
          data:  { qty: { decrement: g.count } },
        })
      }

      // 4. Increment destination inventory counts, one upsert per group.
      for (const g of incGroups.values()) {
        if (g.gradeId) {
          await tx.inventoryItem.upsert({
            where:  { productId_locationId_gradeId: { productId: toProductId, locationId: g.locationId, gradeId: g.gradeId } },
            create: { productId: toProductId, locationId: g.locationId, gradeId: g.gradeId, qty: g.count },
            update: { qty: { increment: g.count } },
          })
        } else {
          const existingInv = await tx.inventoryItem.findFirst({
            where: { productId: toProductId, locationId: g.locationId, gradeId: null },
          })
          if (existingInv) {
            await tx.inventoryItem.update({ where: { id: existingInv.id }, data: { qty: { increment: g.count } } })
          } else {
            await tx.inventoryItem.create({ data: { productId: toProductId, locationId: g.locationId, gradeId: null, qty: g.count } })
          }
        }
      }
    }, { timeout: 60_000, maxWait: 10_000 })
  } catch (err) {
    console.error('[convert-sku] transaction failed:', err)
    const message = err instanceof Error ? err.message : 'Conversion failed'
    return NextResponse.json({ error: message }, { status: 500 })
  }

  return NextResponse.json({ convertedCount: toConvert.length })
}
