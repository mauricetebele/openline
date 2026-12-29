import { prisma } from '@/lib/prisma'
import { getActiveTakeoverLabels, normalizeAlias } from './takeover'
import { loadCsBetaOrderContext } from './order-context'
import { serializeAttachments } from './serialize'
import { getCsBetaMailboxStatus } from './mailbox'
import { CS_BETA_REWRITE_STALE_MS } from './rewrite'
import { latestAmazonNoResponseNeededUrl } from './no-response-needed'
import { csBetaShouldShowProposedResponse } from './needs-reply'

export async function loadCsBetaThreadDetail(id: string) {
  const thread = await prisma.csBetaThread.findUnique({
    where: { id },
    include: {
      messages: { orderBy: { receivedAt: 'asc' } },
      drafts: { orderBy: { createdAt: 'desc' }, take: 10 },
      feedback: { orderBy: { createdAt: 'desc' } },
      sendAttempts: { orderBy: { sentAt: 'desc' }, take: 10 },
      escalations: { where: { archivedAt: null }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
  })
  if (!thread) return null

  if (
    thread.rewriteStatus === 'PENDING'
    && thread.rewriteRequestedAt
    && Date.now() - thread.rewriteRequestedAt.getTime() >= CS_BETA_REWRITE_STALE_MS
  ) {
    const staleError = 'Maximus did not post a rewritten draft in time. You can send the rewrite request again.'
    await prisma.csBetaThread.update({
      where: { id: thread.id },
      data: { rewriteStatus: 'FAILED', rewriteError: staleError },
    })
    thread.rewriteStatus = 'FAILED'
    thread.rewriteError = staleError
  }

  const [orderContext, mailbox, takeoverLabels] = await Promise.all([
    loadCsBetaOrderContext(thread.amazonOrderId),
    getCsBetaMailboxStatus(),
    getActiveTakeoverLabels([thread.buyerAlias]),
  ])
  const takeoverLabel = takeoverLabels.get(normalizeAlias(thread.buyerAlias))

  return {
    thread: {
      ...thread,
      adminOnly: takeoverLabel !== undefined,
      takenOverByLabel: takeoverLabel ?? null,
      outboundAttachments: serializeAttachments(thread.outboundAttachments),
      amazonNoResponseNeededUrl: latestAmazonNoResponseNeededUrl(thread.messages),
      showProposedResponse: csBetaShouldShowProposedResponse(thread),
      messages: thread.messages.map(m => ({
        ...m,
        attachments: serializeAttachments(m.attachments),
      })),
      activeEscalation: thread.escalations[0]
        ? {
            id: thread.escalations[0].id,
            note: thread.escalations[0].note,
            escalatedByName: thread.escalations[0].escalatedByName,
            escalatedByEmail: thread.escalations[0].escalatedByEmail,
            createdAt: thread.escalations[0].createdAt,
          }
        : null,
      escalations: undefined,
    },
    orderContext,
    mailbox: { address: mailbox.mailbox, connected: mailbox.connected, reason: mailbox.reason },
  }
}
