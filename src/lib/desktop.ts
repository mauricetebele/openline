/**
 * Desktop tray app — shared server helpers. The app authenticates every request
 * with a pairing token (Authorization: Bearer <token>) the user generated in
 * Settings. Tokens map 1:1 to a user; polling with one both heartbeats presence
 * and reads that user's pending nudges.
 */
import { randomBytes } from 'crypto'
import { prisma } from '@/lib/prisma'

export function generateDesktopToken(): string {
  return 'olm_' + randomBytes(24).toString('hex')
}

/** Resolve a Bearer desktop token to its owner, or null if missing/invalid. */
export async function authDesktopToken(req: Request): Promise<{ id: string; userId: string } | null> {
  const header = req.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return null
  return prisma.desktopToken.findUnique({ where: { token }, select: { id: true, userId: true } })
}
