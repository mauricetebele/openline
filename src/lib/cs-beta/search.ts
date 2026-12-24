/**
 * CS Beta thread search: case-insensitive partial matching for the inbox list.
 * Client filtering uses the list-row fields; the API also searches message
 * bodies, reply addresses, dash-stripped order numbers, and related tracking.
 */
import type { Prisma, PrismaClient } from '@prisma/client'

export const CS_BETA_THREAD_LIST_TAKE = 500
export const CS_BETA_SEARCH_QUERY_MAX = 200

const INSENSITIVE = 'insensitive' as const

export type CsBetaSearchableThread = {
  amazonOrderId?: string | null
  buyerAlias?: string | null
  buyerName?: string | null
  subject?: string | null
  summary?: string | null
  replyToAddress?: string | null
}

export function normalizeCsBetaSearchQuery(raw: string | null | undefined): string {
  return (raw ?? '').trim().slice(0, CS_BETA_SEARCH_QUERY_MAX)
}

export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

export function formatAmazonOrderIdFromDigits(digits: string): string | null {
  if (!/^\d{17}$/.test(digits)) return null
  return `${digits.slice(0, 3)}-${digits.slice(3, 10)}-${digits.slice(10)}`
}

export function looksLikeOrderNumberQuery(query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return false
  const digits = digitsOnly(trimmed)
  return digits.length >= 3 && /^[\d\s-]+$/.test(trimmed)
}

function containsInsensitive(q: string): Prisma.StringFilter {
  return { contains: q, mode: INSENSITIVE }
}

function containsInsensitiveNullable(q: string): Prisma.StringNullableFilter {
  return { contains: q, mode: INSENSITIVE }
}

export function threadMatchesCsBetaSearch(thread: CsBetaSearchableThread, rawQuery: string): boolean {
  const q = normalizeCsBetaSearchQuery(rawQuery)
  if (!q) return true

  const haystack = [
    thread.amazonOrderId,
    thread.amazonOrderId ? digitsOnly(thread.amazonOrderId) : '',
    thread.buyerAlias,
    thread.buyerName,
    thread.subject,
    thread.summary,
    thread.replyToAddress,
  ].filter((part): part is string => !!part).join('\n').toLowerCase()

  const needle = q.toLowerCase()
  if (haystack.includes(needle)) return true

  if (looksLikeOrderNumberQuery(q)) {
    const qDigits = digitsOnly(q)
    if (qDigits && haystack.includes(qDigits)) return true
  }

  return false
}

export function csBetaThreadTextSearchOr(rawQuery: string): Prisma.CsBetaThreadWhereInput[] {
  const q = normalizeCsBetaSearchQuery(rawQuery)
  if (!q) return []

  const text = containsInsensitiveNullable(q)
  const requiredText = containsInsensitive(q)
  const ors: Prisma.CsBetaThreadWhereInput[] = [
    { buyerName: text },
    { buyerAlias: requiredText },
    { amazonOrderId: text },
    { subject: text },
    { summary: text },
    { replyToAddress: requiredText },
    { proposedResponse: text },
    { approvedResponse: text },
    {
      messages: {
        some: {
          OR: [
            { bodyText: requiredText },
            { sender: requiredText },
            { subject: text },
            { replyTo: text },
          ],
        },
      },
    },
  ]

  const formatted = formatAmazonOrderIdFromDigits(digitsOnly(q))
  if (formatted && formatted.toLowerCase() !== q.toLowerCase()) {
    ors.push({ amazonOrderId: containsInsensitiveNullable(formatted) })
  }

  return ors
}

export function mergeCsBetaThreadSearchWhere(
  statusWhere: Prisma.CsBetaThreadWhereInput,
  searchOr: Prisma.CsBetaThreadWhereInput[],
): Prisma.CsBetaThreadWhereInput {
  if (searchOr.length === 0) return statusWhere
  if (Object.keys(statusWhere).length === 0) return { OR: searchOr }
  return { AND: [statusWhere, { OR: searchOr }] }
}

type SearchPrisma = Pick<PrismaClient, 'order' | 'mFNReturn' | '$queryRaw'>

export async function resolveCsBetaThreadSearchWhere(
  prisma: SearchPrisma,
  rawQuery: string,
  statusWhere: Prisma.CsBetaThreadWhereInput,
): Promise<Prisma.CsBetaThreadWhereInput> {
  const q = normalizeCsBetaSearchQuery(rawQuery)
  if (!q) return statusWhere

  const searchOr = csBetaThreadTextSearchOr(q)
  const extraThreadIds = new Set<string>()
  const extraOrderIds = new Set<string>()

  const lookups: Promise<void>[] = []

  if (looksLikeOrderNumberQuery(q)) {
    const digits = digitsOnly(q)
    lookups.push(
      prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM "cs_beta_threads"
        WHERE "amazonOrderId" IS NOT NULL
          AND REPLACE("amazonOrderId", '-', '') ILIKE ${'%' + digits + '%'}
        LIMIT ${CS_BETA_THREAD_LIST_TAKE}
      `.then(rows => {
        for (const row of rows) extraThreadIds.add(row.id)
      }).catch(() => {}),
    )
  }

  lookups.push(
    prisma.order.findMany({
      where: {
        OR: [
          { shipTracking: containsInsensitiveNullable(q) },
          { shipToName: containsInsensitiveNullable(q) },
          { amazonOrderId: containsInsensitive(q) },
          { label: { trackingNumber: containsInsensitive(q) } },
          { packages: { some: { trackingNumber: containsInsensitive(q) } } },
        ],
      },
      select: { amazonOrderId: true },
      take: 100,
    }).then(rows => {
      for (const row of rows) extraOrderIds.add(row.amazonOrderId)
    }).catch(() => {}),
  )

  lookups.push(
    prisma.mFNReturn.findMany({
      where: { trackingNumber: containsInsensitiveNullable(q) },
      select: { orderId: true },
      take: 50,
    }).then(rows => {
      for (const row of rows) extraOrderIds.add(row.orderId)
    }).catch(() => {}),
  )

  await Promise.all(lookups)

  if (extraThreadIds.size) searchOr.push({ id: { in: Array.from(extraThreadIds) } })
  if (extraOrderIds.size) searchOr.push({ amazonOrderId: { in: Array.from(extraOrderIds) } })

  return mergeCsBetaThreadSearchWhere(statusWhere, searchOr)
}
