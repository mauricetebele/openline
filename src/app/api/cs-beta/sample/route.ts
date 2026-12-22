/**
 * POST   /api/cs-beta/sample — load clearly labeled SAMPLE threads
 * DELETE /api/cs-beta/sample — remove SAMPLE threads and sample orders
 * Admin only. Never imports historical buyer mail.
 */
import { NextResponse } from 'next/server'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { clearCsBetaSampleData, loadCsBetaSampleData } from '@/lib/cs-beta/sample-data'

export const dynamic = 'force-dynamic'

export async function POST() {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const result = await loadCsBetaSampleData()
  return NextResponse.json({ ok: true, ...result })
}

export async function DELETE() {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const result = await clearCsBetaSampleData()
  return NextResponse.json({ ok: true, ...result })
}
