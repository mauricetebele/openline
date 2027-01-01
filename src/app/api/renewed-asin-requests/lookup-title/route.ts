/**
 * GET /api/renewed-asin-requests/lookup-title?asin=
 * Prefill the Reference ASIN title from stored listings or SP-API Catalog Items.
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { lookupReferenceTitle } from '@/lib/renewed-asin-requests/catalog-title'
import { parseAsin } from '@/lib/renewed-asin-requests/types'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const asin = parseAsin(req.nextUrl.searchParams.get('asin') ?? '')
  if (!asin) return NextResponse.json({ error: 'A valid 10-character ASIN is required' }, { status: 400 })

  const result = await lookupReferenceTitle(asin)
  return NextResponse.json(result)
}
