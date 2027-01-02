/**
 * POST /api/returns/needs-label/[id]/ignore
 * Move a Needs Label return into Archived, tagged Ignored.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { ignoreNeedsLabelReturn } from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'

export async function POST(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const result = await ignoreNeedsLabelReturn(params.id, user.name || user.email)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.httpStatus })

  return NextResponse.json({
    ok: true,
    alreadyIgnored: result.alreadyIgnored,
    returnId: result.row.id,
    archiveTag: 'ignored',
    needsLabelIgnoredAt: result.row.needsLabelIgnoredAt,
    needsLabelIgnoredBy: result.row.needsLabelIgnoredBy,
  })
}
