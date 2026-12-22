/**
 * PATCH /api/orders/items/[itemId]
 * Body: { sellerSku: string }
 * Updates the sellerSku on a pending order's item.
 * Only allowed when the parent order is in PENDING status.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function PATCH(
  req: NextRequest,
  { params }: { params: { itemId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { sellerSku, gradeId } = await req.json() as { sellerSku?: string; gradeId?: string | null }
  if (typeof sellerSku !== 'string') {
    return NextResponse.json({ error: 'sellerSku must be a string' }, { status: 400 })
  }

  // Verify item exists and its order is still PENDING
  const item = await prisma.orderItem.findUnique({
    where: { id: params.itemId },
    include: { order: { select: { workflowStatus: true } } },
  })
  if (!item) return NextResponse.json({ error: 'Item not found' }, { status: 404 })
  if (item.order.workflowStatus !== 'PENDING') {
    return NextResponse.json({ error: 'SKU can only be edited on PENDING orders' }, { status: 409 })
  }

  const trimmedSku = sellerSku.trim() || null

  // Validate SKU exists as a product or marketplace SKU mapping
  if (trimmedSku) {
    const product = await prisma.product.findUnique({ where: { sku: trimmedSku }, select: { id: true } })
    if (!product) {
      const msku = await prisma.productGradeMarketplaceSku.findFirst({
        where: { sellerSku: trimmedSku },
        select: { id: true },
      })
      if (!msku) {
        return NextResponse.json(
          { error: `SKU "${trimmedSku}" does not match any existing product. Please select a valid SKU.` },
          { status: 400 },
        )
      }
    }
  }

  // Look up the product description for the new SKU (if any)
  const product = trimmedSku
    ? await prisma.product.findUnique({ where: { sku: trimmedSku }, select: { description: true } })
    : null

  const updated = await prisma.orderItem.update({
    where: { id: params.itemId },
    data: {
      sellerSku: trimmedSku,
      // Replace title with the product description if a matching product exists
      ...(product?.description ? { title: product.description } : {}),
      // Save grade selection (null clears the grade)
      ...(gradeId !== undefined ? { gradeId: gradeId || null } : {}),
    },
    select: { id: true, sellerSku: true, title: true, gradeId: true },
  })

  // Resolve the fields the fulfillment grid actually displays (internal SKU +
  // mapped grade) the SAME way GET /api/orders does, so the row updates in place
  // without a page refresh.
  const mapping = trimmedSku
    ? await prisma.productGradeMarketplaceSku.findFirst({
        where: { sellerSku: trimmedSku },
        select: { product: { select: { sku: true } }, grade: { select: { grade: true } } },
      })
    : null
  const selectedGrade = updated.gradeId
    ? await prisma.grade.findUnique({ where: { id: updated.gradeId }, select: { grade: true } })
    : null

  return NextResponse.json({
    ...updated,
    internalSku: mapping?.product.sku ?? null,
    mappedGradeName: selectedGrade?.grade ?? mapping?.grade?.grade ?? null,
  })
}
