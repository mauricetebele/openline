/**
 * Admin takeover of a buyer's CS communication.
 *
 * A takeover is scoped to a buyer (CsBetaThread.buyerAlias), so it covers the
 * current thread AND any future threads/messages from the same buyer. While a
 * takeover is active, only ADMINs may respond on that buyer's threads; everyone
 * else (e.g. MARKETPLACE_CS) can still read but their respond controls are
 * locked. Threads carry an "Admin Only" flag in the UI derived from this.
 */
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { hasRole } from '@/lib/auth-helpers'
import type { AuthUser } from '@/lib/get-auth-user'

export function normalizeAlias(alias: string | null | undefined): string {
  return (alias ?? '').trim().toLowerCase()
}

/** Which of these buyer aliases currently have an ACTIVE takeover (normalized). */
export async function getActiveTakeoverAliases(aliases: string[]): Promise<Set<string>> {
  const norm = Array.from(new Set(aliases.map(normalizeAlias).filter(Boolean)))
  if (norm.length === 0) return new Set()
  const rows = await prisma.csBetaBuyerTakeover.findMany({
    where: { active: true },
    select: { buyerAlias: true, takenOverByLabel: true },
  })
  // Compare normalized, since stored aliases may vary in case/whitespace.
  const wanted = new Set(norm)
  const out = new Set<string>()
  for (const r of rows) {
    const key = normalizeAlias(r.buyerAlias)
    if (wanted.has(key)) out.add(key)
  }
  return out
}

/** Map of normalized buyerAlias → takenOverByLabel for active takeovers in the set. */
export async function getActiveTakeoverLabels(aliases: string[]): Promise<Map<string, string | null>> {
  const norm = new Set(aliases.map(normalizeAlias).filter(Boolean))
  if (norm.size === 0) return new Map()
  const rows = await prisma.csBetaBuyerTakeover.findMany({
    where: { active: true },
    select: { buyerAlias: true, takenOverByLabel: true },
  })
  const out = new Map<string, string | null>()
  for (const r of rows) {
    const key = normalizeAlias(r.buyerAlias)
    if (norm.has(key)) out.set(key, r.takenOverByLabel)
  }
  return out
}

/** Is this specific buyer under active takeover? */
export async function isBuyerTakenOver(buyerAlias: string): Promise<boolean> {
  const set = await getActiveTakeoverAliases([buyerAlias])
  return set.has(normalizeAlias(buyerAlias))
}

/**
 * Guard for respond endpoints. Returns a 403 NextResponse when the thread's
 * buyer is under an active takeover and the user is NOT an admin; otherwise
 * null (allowed). Missing thread → null (let the route's own 404 handle it).
 */
export async function requireRespondAllowed(threadId: string, user: AuthUser): Promise<NextResponse | null> {
  if (hasRole(user, 'ADMIN')) return null
  const thread = await prisma.csBetaThread.findUnique({
    where: { id: threadId },
    select: { buyerAlias: true },
  })
  if (!thread) return null
  if (await isBuyerTakenOver(thread.buyerAlias)) {
    return NextResponse.json(
      { error: 'This buyer is under an admin takeover. Only an admin can respond.' },
      { status: 403 },
    )
  }
  return null
}
