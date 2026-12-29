import type { CsBetaAttachment } from './attachments'
import { isCsBetaAngryCustomer } from './angry-customer'
import { classifyCsBetaMessageType } from './message-type'
import { latestAmazonNoResponseNeededUrl } from './no-response-needed'

export function serializeAttachments(value: unknown): CsBetaAttachment[] {
  if (!Array.isArray(value)) return []
  return value.map((a) => {
    const row = (a && typeof a === 'object') ? a as Record<string, unknown> : {}
    return {
      url: typeof row.url === 'string' ? row.url : null,
      filename: typeof row.filename === 'string' ? row.filename : 'attachment',
      contentType: typeof row.contentType === 'string' ? row.contentType : 'application/octet-stream',
      size: typeof row.size === 'number' ? row.size : 0,
    }
  })
}

export function serializeThreadListItem(t: {
  id: string
  amazonOrderId: string | null
  buyerAlias: string
  buyerName: string | null
  subject: string | null
  status: string
  summary: string | null
  confidence: number | null
  isSample: boolean
  lastMessageAt: Date
  rewriteStatus?: string | null
  _count?: { messages: number }
  escalations?: { id: string }[]
  messages?: { bodyText: string; direction?: string | null; receivedAt?: Date | string | null }[]
  adminOnly?: boolean
  takenOverByLabel?: string | null
}) {
  const latestBuyerMessage = t.messages?.[0]?.bodyText ?? null
  return {
    id: t.id,
    amazonOrderId: t.amazonOrderId,
    buyerAlias: t.buyerAlias,
    buyerName: t.buyerName,
    subject: t.subject,
    status: t.status,
    summary: t.summary,
    confidence: t.confidence,
    isSample: t.isSample,
    lastMessageAt: t.lastMessageAt,
    rewriteStatus: t.rewriteStatus ?? null,
    adminOnly: t.adminOnly ?? false,
    takenOverByLabel: t.takenOverByLabel ?? null,
    messageCount: t._count?.messages ?? 0,
    hasActiveEscalation: (t.escalations?.length ?? 0) > 0,
    messageType: classifyCsBetaMessageType({
      amazonOrderId: t.amazonOrderId,
      subject: t.subject,
      summary: t.summary,
      latestBuyerMessage,
    }),
    angryCustomer: isCsBetaAngryCustomer(latestBuyerMessage, t.subject),
    amazonNoResponseNeededUrl: latestAmazonNoResponseNeededUrl(t.messages),
  }
}
