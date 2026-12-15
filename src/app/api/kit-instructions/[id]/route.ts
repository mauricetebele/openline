/**
 * PATCH  /api/kit-instructions/[id] — update { name?, instructions? }
 * DELETE /api/kit-instructions/[id] — delete (products fall back to no kit)
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await req.json().catch(() => ({}))
  const data: { name?: string; instructions?: string } = {}
  if (typeof body.name === 'string') {
    const name = body.name.trim()
    if (!name) return NextResponse.json({ error: 'Name cannot be empty' }, { status: 400 })
    const clash = await prisma.kitInstruction.findFirst({ where: { name, id: { not: params.id } } })
    if (clash) return NextResponse.json({ error: 'A kit instruction with that name already exists' }, { status: 409 })
    data.name = name
  }
  if (typeof body.instructions === 'string') {
    const instructions = body.instructions.trim()
    if (!instructions) return NextResponse.json({ error: 'Instructions cannot be empty' }, { status: 400 })
    data.instructions = instructions
  }
  const updated = await prisma.kitInstruction.update({ where: { id: params.id }, data })
  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // FK is ON DELETE SET NULL — assigned products simply lose the kit instruction.
  await prisma.kitInstruction.delete({ where: { id: params.id } })
  return NextResponse.json({ ok: true })
}
