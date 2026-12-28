/**
 * Initiate outbound contact with a buyer from the Maximus page by order number.
 *
 * The buyer's reachable address is Amazon's per-order masked relay. We resolve it
 * from an existing CS thread for the order when one exists; otherwise we fetch the
 * order's BuyerInfo.BuyerEmail from SP-API via a Restricted Data Token. The actual
 * send + logging reuses the normal CS Beta follow-up path (Maximus mailbox).
 */
import { prisma } from '@/lib/prisma'
import { SpApiClient } from '@/lib/amazon/sp-api'
import { sendCsBetaFollowUp } from './follow-up'
import type { CsBetaAttachment } from './attachments'

type Resolved =
  | { ok: true; amazonOrderId: string; accountId: string; email: string; buyerName: string | null; threadId: string | null; source: 'thread' | 'amazon' }
  | { ok: false; status: number; error: string }

async function findOrder(input: string): Promise<{ amazonOrderId: string | null; accountId: string; buyerName: string | null } | null> {
  const t = input.trim()
  if (!t) return null
  const where = /^olm-?\d+$/i.test(t)
    ? { olmNumber: parseInt(t.replace(/\D/g, ''), 10) }
    : { amazonOrderId: t }
  return prisma.order.findFirst({ where, select: { amazonOrderId: true, accountId: true, shipToName: true } })
    .then(o => o ? { amazonOrderId: o.amazonOrderId, accountId: o.accountId, buyerName: o.shipToName } : null)
}

export async function resolveBuyerContact(input: string): Promise<Resolved> {
  const order = await findOrder(input)
  if (!order?.amazonOrderId) return { ok: false, status: 404, error: 'No matching order found in Open Line.' }
  const { amazonOrderId, accountId } = order

  // 1) Reuse the relay from an existing thread for this order.
  const thread = await prisma.csBetaThread.findFirst({
    where: { amazonOrderId, isSample: false, replyToAddress: { not: '' } },
    orderBy: { lastMessageAt: 'desc' },
    select: { id: true, replyToAddress: true, buyerName: true },
  })
  if (thread?.replyToAddress) {
    return { ok: true, amazonOrderId, accountId, email: thread.replyToAddress, buyerName: thread.buyerName ?? order.buyerName, threadId: thread.id, source: 'thread' }
  }

  // 2) Otherwise fetch the order's masked buyer email from SP-API (PII via RDT).
  try {
    const client = new SpApiClient(accountId)
    const path = `/orders/v0/orders/${amazonOrderId}`
    const rdt = await client.getRestrictedDataToken([{ method: 'GET', path, dataElements: ['buyerInfo'] }])
    const res = await client.getWithRDT<{ payload?: { BuyerInfo?: { BuyerEmail?: string; BuyerName?: string } } }>(path, rdt)
    const email = res.payload?.BuyerInfo?.BuyerEmail
    if (email) {
      return { ok: true, amazonOrderId, accountId, email, buyerName: res.payload?.BuyerInfo?.BuyerName ?? order.buyerName, threadId: null, source: 'amazon' }
    }
  } catch (err) {
    console.error('[cs-beta/start-outbound] buyerInfo lookup failed:', err instanceof Error ? err.message : err)
  }

  return { ok: false, status: 409, error: 'No buyer messaging address is available for this order. Amazon only exposes the relay address while messaging is open (recent orders, or a buyer who has messaged).' }
}

export async function startCsBetaOutbound(opts: {
  orderInput: string
  subject?: string
  body: string
  attachments?: CsBetaAttachment[]
  reportedBy: string
}): Promise<{ ok: true; threadId: string; email: string; amazonOrderId: string } | { ok: false; status: number; error: string }> {
  if (!opts.body.trim()) return { ok: false, status: 400, error: 'Message text is required.' }

  const contact = await resolveBuyerContact(opts.orderInput)
  if (!contact.ok) return contact

  let threadId = contact.threadId
  if (!threadId) {
    const subject = opts.subject?.trim() || `Regarding your order ${contact.amazonOrderId}`
    const created = await prisma.csBetaThread.create({
      data: {
        threadKey: `outbound:${contact.amazonOrderId}:${Date.now()}`,
        amazonOrderId: contact.amazonOrderId,
        buyerAlias: contact.email,
        buyerName: contact.buyerName,
        replyToAddress: contact.email,
        subject,
        isSample: false,
        status: 'SENT',
        lastMessageAt: new Date(),
      },
      select: { id: true },
    })
    threadId = created.id
  }

  const sent = await sendCsBetaFollowUp({ threadId, body: opts.body, attachments: opts.attachments, reportedBy: opts.reportedBy })
  if (!sent.ok) return sent

  await prisma.csBetaThread.update({ where: { id: threadId }, data: { status: 'SENT' } }).catch(() => {})
  return { ok: true, threadId, email: contact.email, amazonOrderId: contact.amazonOrderId }
}
