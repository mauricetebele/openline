import type { CsBetaAttachment } from './attachments'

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
}) {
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
    messageCount: t._count?.messages ?? 0,
    hasActiveEscalation: (t.escalations?.length ?? 0) > 0,
  }
}
