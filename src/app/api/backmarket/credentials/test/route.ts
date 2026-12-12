/**
 * POST /api/backmarket/credentials/test
 *
 * Live connectivity test for the Back Market API. Validates auth/reachability
 * against the ORDERS endpoint (which is not feature-gated), and separately
 * probes the LISTINGS endpoint so we can report when Back Market has disabled
 * the stock/listings feature for the account (403 E004) without failing the
 * overall test.
 *
 * Body (optional): { apiKey } — test an entered-but-unsaved key; otherwise the
 * active saved credential is used.
 *
 * Returns: { ok, error?, orders?, listingsDisabled?, listingsError? }
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { decrypt } from '@/lib/crypto'
import { BackMarketClient } from '@/lib/backmarket/client'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  let apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : ''

  if (!apiKey) {
    const cred = await prisma.backMarketCredential.findFirst({ where: { isActive: true } })
    if (!cred) return NextResponse.json({ ok: false, error: 'No Back Market API key is configured yet.' }, { status: 400 })
    apiKey = decrypt(cred.apiKeyEnc)
  }

  const client = new BackMarketClient(apiKey)

  // 1) Auth / connectivity — Orders endpoint (not feature-gated).
  let orders: number | undefined
  try {
    const res = await client.get<{ results?: unknown[] }>('/orders', { state: 1, page: 1 })
    orders = Array.isArray(res?.results) ? res.results.length : undefined
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const friendly = /401|403/.test(msg)
      ? 'Back Market rejected the API key (unauthorized). Double-check the key.'
      : `Could not reach Back Market: ${msg}`
    return NextResponse.json({ ok: false, error: friendly }, { status: 200 })
  }

  // 2) Stock/listings feature probe — informational only (currently disabled, 403 E004).
  let listingsDisabled = false
  let listingsError: string | undefined
  try {
    await client.get('/listings', { page: 1 })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    listingsDisabled = true
    listingsError = msg
  }

  return NextResponse.json({ ok: true, orders, listingsDisabled, listingsError })
}
