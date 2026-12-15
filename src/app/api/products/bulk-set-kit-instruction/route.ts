/**
 * POST /api/products/bulk-set-kit-instruction
 * Body: { productIds: string[], kitInstructionId: string | null }
 * Assign (or clear) a kit-instruction preset on many products at once.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { productIds, kitInstructionId } = body as { productIds: string[]; kitInstructionId: string | null }
  if (!Array.isArray(productIds) || productIds.length === 0) {
    return NextResponse.json({ error: 'No products specified' }, { status: 400 })
  }
  if (kitInstructionId) {
    const ki = await prisma.kitInstruction.findUnique({ where: { id: kitInstructionId } })
    if (!ki) return NextResponse.json({ error: 'Kit instruction not found' }, { status: 404 })
  }
  const result = await prisma.product.updateMany({
    where: { id: { in: productIds } },
    data: { kitInstructionId: kitInstructionId ?? null },
  })
  return NextResponse.json({ updated: result.count })
}
