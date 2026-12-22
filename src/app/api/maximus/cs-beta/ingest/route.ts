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

  return NextResponse.json({
    ok: true,
    duplicate: false,
    threadId: thread.id,
    messageId: message.id,
    amazonOrderId,
    threadKey,
  })
}
