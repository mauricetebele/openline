/**
 * POST /api/cs-beta/ingest-now — ask Maximus to check the CS mailbox now.
 * Admin / Marketplace CS only. Signs the webhook Stripe-style with
 * MAXIMUS_CS_BETA_INGEST_WEBHOOK_SECRET.
 */
import { NextResponse } from 'next/server'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import {
  finishCsBetaIngest,
  readCsBetaIngestWebhookConfig,
  triggerCsBetaIngestWebhook,
  tryBeginCsBetaIngest,
} from '@/lib/cs-beta/ingest-now'

export const dynamic = 'force-dynamic'

export async function POST() {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const config = readCsBetaIngestWebhookConfig()
  if (!config.ok) {
    return NextResponse.json({ ok: false, error: config.error }, { status: 503 })
  }

  const gate = tryBeginCsBetaIngest()
  if (!gate.ok) {
    return NextResponse.json({ ok: false, error: gate.error }, { status: gate.status })
  }

  try {
    const result = await triggerCsBetaIngestWebhook({
      url: config.url,
      secret: config.secret,
      requestedBy: user.email || user.dbId,
    })
    if (!result.ok) {
      finishCsBetaIngest(false)
      return NextResponse.json({ ok: false, error: result.error }, { status: 502 })
    }
    finishCsBetaIngest(true)
    return NextResponse.json({ ok: true, triggeredAt: result.triggeredAt })
  } catch {
    finishCsBetaIngest(false)
    return NextResponse.json({ ok: false, error: 'Could not trigger Maximus ingest.' }, { status: 502 })
  }
}
