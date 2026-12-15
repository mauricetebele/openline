/**
 * GET  /api/kit-instructions — list all kit-instruction presets (+ product count)
 * POST /api/kit-instructions — create a preset { name, instructions }
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const rows = await prisma.kitInstruction.findMany({
    orderBy: { name: 'asc' },
    include: { _count: { select: { products: true } } },
  })
  return NextResponse.json(rows.map(r => ({
    id: r.id, name: r.name, instructions: r.instructions, productCount: r._count.products,
  })))
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : ''
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  if (!instructions) return NextResponse.json({ error: 'Instructions are required' }, { status: 400 })
  const exists = await prisma.kitInstruction.findUnique({ where: { name } })
  if (exists) return NextResponse.json({ error: 'A kit instruction with that name already exists' }, { status: 409 })
  const created = await prisma.kitInstruction.create({ data: { name, instructions } })
  return NextResponse.json(created, { status: 201 })
}
