/**
 * Auto Process settings singleton: master switch, midnight (America/New_York)
 * auto-off, and the DB run lock.
 */
import { randomUUID } from 'crypto'
import type { AutoProcessSettings } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { isPastMidnightCutoff } from './ny-time'

export const SETTINGS_ID = 'singleton'

/** A lock older than this is treated as abandoned (crashed / timed-out cycle). */
export const LOCK_STALE_MS = 10 * 60_000

export async function getAutoProcessSettings(): Promise<AutoProcessSettings> {
  // Plain read on the hot path (every open grid polls the status each minute);
  // only create the singleton the first time.
  const existing = await prisma.autoProcessSettings.findUnique({ where: { id: SETTINGS_ID } })
  if (existing) return existing
  return prisma.autoProcessSettings.upsert({
    where:  { id: SETTINGS_ID },
    create: { id: SETTINGS_ID },
    update: {},
  })
}

/**
 * Reads the settings and enforces the nightly cutoff: if the master switch is
 * ON but was turned on before today's New York midnight (or has no enabledAt),
 * persist enabled=false. It stays OFF until an admin turns it back on.
 */
export async function getSettingsEnforcingMidnight(now: Date = new Date()): Promise<AutoProcessSettings> {
  const s = await getAutoProcessSettings()
  if (!s.enabled || !isPastMidnightCutoff(s.enabledAt, now)) return s

  // Conditional on the enabledAt we read, so an admin re-enabling at 00:00:01
  // (which bumps enabledAt) is never clobbered by a racing stale read.
  const res = await prisma.autoProcessSettings.updateMany({
    where: { id: SETTINGS_ID, enabled: true, enabledAt: s.enabledAt },
    data:  { enabled: false, autoOffAt: now, updatedBy: 'midnight-auto-off' },
  })
  if (res.count > 0) console.log('[AutoProcess] midnight America/New_York auto-off (enabledAt=%s)', s.enabledAt?.toISOString() ?? 'null')
  return getAutoProcessSettings()
}

/** Lightweight "is Auto Process on right now" check (with midnight cutoff). */
export async function isAutoProcessEnabled(): Promise<boolean> {
  return (await getSettingsEnforcingMidnight()).enabled
}

/**
 * Atomically claims the run lock. Succeeds only when the switch is ON and the
 * lock is free or stale. Returns the lock token, or null if not acquired.
 */
export async function acquireAutoProcessLock(now: Date = new Date()): Promise<string | null> {
  const token = randomUUID()
  const staleBefore = new Date(now.getTime() - LOCK_STALE_MS)
  const res = await prisma.autoProcessSettings.updateMany({
    where: {
      id: SETTINGS_ID,
      enabled: true,
      OR: [{ lockToken: null }, { lockedAt: null }, { lockedAt: { lt: staleBefore } }],
    },
    data: { lockToken: token, lockedAt: now },
  })
  return res.count > 0 ? token : null
}

/** Releases the lock only if we still own it. */
export async function releaseAutoProcessLock(token: string): Promise<void> {
  await prisma.autoProcessSettings.updateMany({
    where: { id: SETTINGS_ID, lockToken: token },
    data:  { lockToken: null, lockedAt: null },
  }).catch(err => console.error('[AutoProcess] failed to release lock:', err))
}

/** Heartbeat so a long but healthy cycle isn't mistaken for a stale lock. */
export async function touchAutoProcessLock(token: string): Promise<boolean> {
  const res = await prisma.autoProcessSettings.updateMany({
    where: { id: SETTINGS_ID, lockToken: token },
    data:  { lockedAt: new Date() },
  })
  return res.count > 0
}
