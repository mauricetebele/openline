/**
 * DELETE /api/cs-beta/holdover/windows/[id]
 */
import { NextRequest, NextResponse } from 'next/server'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { deleteHoldoverCustomWindow, loadHoldoverConfig } from '@/lib/cs-beta/holdover-store'

export const dynamic = 'force-dynamic'

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const ok = await deleteHoldoverCustomWindow(params.id)
  if (!ok) return NextResponse.json({ error: 'Window not found' }, { status: 404 })
  const config = await loadHoldoverConfig()
  return NextResponse.json({ ok: true, customWindows: config.customWindows })
}
