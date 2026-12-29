/**
 * GET/POST /api/ebay/account-deletion
 *
 * eBay Marketplace Account Deletion/Closure notification endpoint.
 * Required before eBay enables production API keys.
 *
 * GET  ?challenge_code=…  — endpoint ownership challenge (SHA-256 hex).
 * POST                    — account-deletion notification; ack 200 quickly.
 *
 * PUBLIC: listed in PUBLIC_PATHS in src/middleware.ts so eBay's unauthenticated
 * requests are not redirected to /login. Signature verification (X-EBAY-SIGNATURE)
 * is skipped for now.
 *
 * Docs: https://developer.ebay.com/develop/guides/sell/marketplace-user-account-deletion
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  ebayChallengeResponse,
  ebayDeletionEndpointUrl,
  ebayVerificationToken,
} from '@/lib/ebay/account-deletion'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const challengeCode = req.nextUrl.searchParams.get('challenge_code')
  if (!challengeCode) {
    return NextResponse.json({ error: 'Missing challenge_code' }, { status: 400 })
  }

  const verificationToken = ebayVerificationToken()
  if (!verificationToken) {
    // Never log the token value — it is a shared secret with eBay.
    console.error('[ebay/account-deletion] EBAY_VERIFICATION_TOKEN is not configured')
    return NextResponse.json(
      { error: 'EBAY_VERIFICATION_TOKEN is not configured on the server' },
      { status: 500 },
    )
  }

  const challengeResponse = ebayChallengeResponse(
    challengeCode,
    verificationToken,
    ebayDeletionEndpointUrl(),
  )
  return NextResponse.json({ challengeResponse }, { status: 200 })
}

export async function POST(req: NextRequest) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    // Malformed JSON must not 500; eBay retries non-2xx, so ack 200.
    console.warn('[ebay/account-deletion] malformed JSON notification')
    return NextResponse.json({ ok: true }, { status: 200 })
  }

  const payload = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const metadata =
    payload.metadata && typeof payload.metadata === 'object'
      ? (payload.metadata as Record<string, unknown>)
      : {}
  const notification =
    payload.notification && typeof payload.notification === 'object'
      ? (payload.notification as Record<string, unknown>)
      : {}
  const data =
    notification.data && typeof notification.data === 'object'
      ? (notification.data as Record<string, unknown>)
      : {}

  const topic = typeof metadata.topic === 'string' ? metadata.topic : undefined
  const notificationId =
    typeof notification.notificationId === 'string' ? notification.notificationId : undefined
  const userId = typeof data.userId === 'string' ? data.userId : undefined

  // Minimal log: topic + notificationId + userId. No eiasToken or other secrets.
  console.log(
    `[ebay/account-deletion] topic=${topic ?? '-'} notificationId=${notificationId ?? '-'} userId=${userId ?? '-'}`,
  )

  // TODO: delete stored eBay user data for this userId/username/eiasToken once
  // Openline persists any eBay buyer/seller personal data. No deletion is needed
  // today — the app does not store eBay user records beyond the connected seller
  // credential.

  return NextResponse.json({ ok: true }, { status: 200 })
}
