/**
 * GET /api/nori/requests — latest 20 Nori requests (newest first) for the
 * results feed on the Nori page.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const requests = await prisma.noriRequest.findMany({
    orderBy: { createdAt: 'desc' },
    take: 20,
  })

  return NextResponse.json({ requests })
}
