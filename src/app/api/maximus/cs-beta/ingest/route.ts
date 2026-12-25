/**
 * POST /api/maximus/cs-beta/ingest
 * Maximus posts one Amazon buyer-message notification.
 * Idempotent on gmailMessageId. Creates or appends the order+buyer thread.
 *
 * Auth: Authorization: Bearer ${MAXIMUS_CS_BETA_KEY}
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { storeCsBetaAttachments } from '@/lib/cs-beta/attachments'
import {
  buyerDisplayName, csBetaThreadKey, normalizeBuyerAlias, parseAmazonOrderId,
} from '@/lib/cs-beta/parse'
import { maybeSendCsBetaHoldover } from '@/lib/cs-beta/holdover-send'

export const dynamic = 'force-dynamic'

const attachmentSchema = z.object({
  url: z.string().optional(),
  filename: z.string().optional(),
  contentType: z.string().optional(),
  size: z.number().optional(),
  contentBase64: z.string().optional(),
})

const bodySchema = z.object({
  gmailMessageId: z.string().min(1),
  gmailThreadId: z.string().optional().nullable(),
  rfcMessageId: z.string().optional().nullable(),
  sender: z.string().min(1),
  buyerAlias: z.string().optional().nullable(),
  replyTo: z.string().optional().nullable(),
  subject: z.string().optional().nullable(),
  bodyText: z.string().min(1),
  receivedAt: z.string().min(1),
  amazonOrderId: z.string().optional().nullable(),
  attachments: z.array(attachmentSchema).optional(),
  isSample: z.boolean().optional(),
})

export async function POST(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }
  const b = parsed.data

  const existing = await prisma.csBetaMessage.findUnique({
    where: { gmailMessageId: b.gmailMessageId },
    select: { id: true, threadId: true },
  })
  if (existing) {
    return NextResponse.json({ ok: true, duplicate: true, threadId: existing.threadId, messageId: existing.id })
  }

  const receivedAt = new Date(b.receivedAt)
  if (Number.isNaN(receivedAt.getTime())) {
    return NextResponse.json({ error: 'receivedAt must be an ISO timestamp' }, { status: 400 })
  }

  const buyerAlias = normalizeBuyerAlias(b.buyerAlias || b.replyTo || b.sender)
  const replyToAddress = normalizeBuyerAlias(b.replyTo || buyerAlias)
  const amazonOrderId = parseAmazonOrderId(b.amazonOrderId, b.subject, b.bodyText)
  const threadKey = csBetaThreadKey({ amazonOrderId, buyerAlias, gmailThreadId: b.gmailThreadId })
  const attachments = await storeCsBetaAttachments(b.attachments ?? [])

  const thread = await prisma.csBetaThread.upsert({
    where: { threadKey },
    update: {
      lastMessageAt: receivedAt,
      gmailThreadId: b.gmailThreadId ?? undefined,
      replyToAddress,
      subject: b.subject ?? undefined,
      buyerName: buyerDisplayName(b.sender, buyerAlias) ?? undefined,
      amazonOrderId: amazonOrderId ?? undefined,
      // New buyer mail always reopens the thread, including SENT and NO_RESPONSE_NEEDED.
      status: 'NEEDS_REVIEW',
      approvedResponse: null,
      outboundAttachments: Prisma.DbNull,
    },
    create: {
      threadKey,
      amazonOrderId,
      buyerAlias,
      buyerName: buyerDisplayName(b.sender, buyerAlias),
      replyToAddress,
      gmailThreadId: b.gmailThreadId ?? null,
      subject: b.subject ?? null,
      isSample: !!b.isSample,
      lastMessageAt: receivedAt,
    },
  })

  const message = await prisma.csBetaMessage.create({
    data: {
      threadId: thread.id,
      gmailMessageId: b.gmailMessageId,
      gmailThreadId: b.gmailThreadId ?? null,
      rfcMessageId: b.rfcMessageId ?? null,
      direction: 'INBOUND',
      sender: b.sender,
      replyTo: replyToAddress,
      subject: b.subject ?? null,
      bodyText: b.bodyText,
      receivedAt,
      attachments: attachments.length ? attachments : undefined,
    },
  })

  // Notify CS agents who opted in (best-effort — never block or fail ingest on it).
  // Skipped for sample threads (UI-test data).
  if (!thread.isSample) {
    notifyCsAgents({
      customerName: thread.buyerName || buyerAlias,
      amazonOrderId,
      bodyText: b.bodyText,
      threadId: thread.id,
    }).catch(err => console.error('[cs-beta ingest] notify failed:', err))
  }

  const holdover = await maybeSendCsBetaHoldover({
    threadId: thread.id,
    isSample: thread.isSample,
    buyerName: thread.buyerName,
    replyToAddress,
    subject: b.subject ?? thread.subject,
    gmailThreadId: b.gmailThreadId ?? thread.gmailThreadId,
    rfcMessageId: b.rfcMessageId ?? null,
    receivedAt,
  })

  return NextResponse.json({
    ok: true,
    duplicate: false,
    threadId: thread.id,
    messageId: message.id,
    amazonOrderId,
    threadKey,
    holdover,
  })
}

async function notifyCsAgents(opts: { customerName: string; amazonOrderId: string | null; bodyText: string; threadId: string }) {
  const recipients = await prisma.user.findMany({
    where: {
      csBetaEmailNotify: true,
      OR: [{ role: 'MARKETPLACE_CS' }, { secondaryRoles: { has: 'MARKETPLACE_CS' } }],
    },
    select: { email: true },
  })
  const to = recipients.map(r => r.email).filter(Boolean)
  if (to.length === 0) return

  const { resend } = await import('@/lib/resend')
  const subject = `Prime Mobility CS Message Received, ${opts.customerName}${opts.amazonOrderId ? `, Order ${opts.amazonOrderId}` : ''}`
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://openlinemobility.vercel.app'
  const snippet = opts.bodyText.length > 400 ? `${opts.bodyText.slice(0, 400)}…` : opts.bodyText
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a;line-height:1.5">
    <p style="font-size:15px;font-weight:600;margin:0 0 8px">New Customer Service message received</p>
    <table style="font-size:13px;border-collapse:collapse">
      <tr><td style="color:#888;padding:2px 10px 2px 0">Customer</td><td><strong>${esc(opts.customerName)}</strong></td></tr>
      ${opts.amazonOrderId ? `<tr><td style="color:#888;padding:2px 10px 2px 0">Order</td><td><strong>${esc(opts.amazonOrderId)}</strong></td></tr>` : ''}
    </table>
    <div style="margin:12px 0;padding:10px 12px;background:#f5f5f5;border-radius:6px;font-size:13px;white-space:pre-wrap">${esc(snippet)}</div>
    <a href="${appUrl}/cs-beta" style="display:inline-block;background:#146eb4;color:#fff;text-decoration:none;font-size:13px;font-weight:600;padding:8px 16px;border-radius:6px">Open Maximus</a>
  </div>`

  // Resend: one send per recipient keeps addresses private.
  await Promise.all(to.map(addr =>
    resend.emails.send({ from: 'Open Line Mobility <maurice@openline.us>', to: addr, subject, html })
      .catch(err => console.error('[cs-beta ingest] email to %s failed:', addr, err)),
  ))
}
