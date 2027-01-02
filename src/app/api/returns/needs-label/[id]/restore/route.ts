/**
 * POST /api/returns/needs-label/[id]/restore
 * Unignore / restore an ignored Needs Label return back to the active list.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { restoreNeedsLabelReturn } from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'

export async function POST(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const result = await restoreNeedsLabelReturn(params.id)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.httpStatus })

  return NextResponse.json({
    ok: true,
    returnId: result.row.id,
    archiveTag: null,
  })
}
