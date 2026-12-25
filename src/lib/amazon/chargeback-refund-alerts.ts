/**
 * Chargeback-refund alerts.
 *
 * Amazon emits a "ChargebackRefund" financial transaction when it refunds a buyer
 * via a chargeback/A-to-z claim. This surfaces each one as an Alert (type
 * CHARGEBACK_REFUND) on the /alerts page the moment it lands in the reports.
 *
 * Idempotent: one alert per distinct chargeback refund. A refund can appear as
 * several transactions across its Deferred → Released lifecycle, so we collapse
 * by a stable refund key (Amazon REFUND_ID → orderId+amount → txn id) and never
 * create a second alert for a key we've already alerted on. Safe to run after
 * every sync and for one-off backfills.
 */
import { prisma } from '@/lib/prisma'

interface RelId { relatedIdentifierName?: string; relatedIdentifierValue?: string }

function refundKeyOf(relatedIdentifiers: unknown, orderId: string | null, amount: number, txnId: string): string {
  const rel = Array.isArray(relatedIdentifiers) ? (relatedIdentifiers as RelId[]) : []
  const rid = rel.find(r => r?.relatedIdentifierName === 'REFUND_ID')?.relatedIdentifierValue
  if (rid) return `refund:${rid}`
  if (orderId) return `order:${orderId}:${amount.toFixed(2)}`
  return `txn:${txnId}`
}

const STATUS_RANK: Record<string, number> = { RELEASED: 3, DEFERRED_RELEASED: 2, DEFERRED: 1 }

function money(amount: number, currency: string): string {
  return `${currency === 'USD' ? '$' : currency + ' '}${amount.toFixed(2)}`
}

export async function syncChargebackRefundAlerts(
  opts?: { since?: Date; accountId?: string },
): Promise<{ created: number; scanned: number }> {
  const where: { transactionType: string; postedDate?: { gte: Date }; accountId?: string } = {
    transactionType: 'ChargebackRefund',
  }
  if (opts?.since) where.postedDate = { gte: opts.since }
  if (opts?.accountId) where.accountId = opts.accountId

  const txns = await prisma.amazonTransaction.findMany({
    where,
    select: {
      id: true, orderId: true, totalAmount: true, currency: true,
      postedDate: true, transactionStatus: true, accountId: true, relatedIdentifiers: true,
    },
    orderBy: { postedDate: 'desc' },
  })
  if (txns.length === 0) return { created: 0, scanned: 0 }

  // Collapse to one canonical transaction per refund (most-settled status wins).
  const byKey = new Map<string, { key: string; txn: typeof txns[number]; amount: number }>()
  for (const t of txns) {
    const amount = Math.abs(Number(t.totalAmount))
    const key = refundKeyOf(t.relatedIdentifiers, t.orderId, amount, t.id)
    const prev = byKey.get(key)
    if (!prev) { byKey.set(key, { key, txn: t, amount }); continue }
    const better = (STATUS_RANK[t.transactionStatus] ?? 0) > (STATUS_RANK[prev.txn.transactionStatus] ?? 0)
      || ((STATUS_RANK[t.transactionStatus] ?? 0) === (STATUS_RANK[prev.txn.transactionStatus] ?? 0) && t.postedDate > prev.txn.postedDate)
    if (better) byKey.set(key, { key, txn: t, amount })
  }

  // Which refund keys already have an alert?
  const existing = await prisma.alert.findMany({ where: { type: 'CHARGEBACK_REFUND' }, select: { metadata: true } })
  const seen = new Set<string>()
  for (const a of existing) {
    const k = (a.metadata as { dedupKey?: string } | null)?.dedupKey
    if (k) seen.add(k)
  }

  let created = 0
  for (const { key, txn, amount } of Array.from(byKey.values())) {
    if (seen.has(key)) continue
    const m = money(amount, txn.currency)
    const posted = txn.postedDate.toLocaleDateString('en-US')
    await prisma.alert.create({
      data: {
        type: 'CHARGEBACK_REFUND',
        title: `Chargeback refund: ${m}${txn.orderId ? ` · Order ${txn.orderId}` : ''}`,
        message: `Amazon issued a chargeback refund of ${m}${txn.orderId ? ` on order ${txn.orderId}` : ''} (posted ${posted}).`,
        metadata: {
          dedupKey: key,
          transactionId: txn.id,
          orderId: txn.orderId ?? undefined,
          amount,
          currency: txn.currency,
          postedDate: txn.postedDate.toISOString(),
          status: txn.transactionStatus,
          accountId: txn.accountId,
        },
        // Order alerts by when the chargeback actually posted.
        createdAt: txn.postedDate,
      },
    })
    seen.add(key)
    created++
  }
  return { created, scanned: txns.length }
}
