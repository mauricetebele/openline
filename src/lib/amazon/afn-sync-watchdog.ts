/**
 * FBA sync health: freshness for the FBA Sales page and the email watchdog
 * (/api/cron/sync-watchdog).
 *
 * Freshness is the cursor's committed "data current through" (windowStart),
 * not job status and not the newest order — so a quiet period with no orders is
 * not a false alarm, while a stream that never committed a window (still at its
 * seed) counts as stale.
 *
 * Alerts: one email when problems appear; repeats are suppressed for 12h unless
 * a NEW problem appears. During the initial backfill the data is stale by
 * design — that produces one clearly-worded "catching up" alert, not a stream
 * of them. Suppression state is read from previous watchdog cron_runs, so the
 * watchdog works even when the cursor table is empty (or missing).
 */
import type { PrismaClient } from '@prisma/client'
import { AFN_STREAMS, buildStreamHealth, type CursorState, type StreamHealth } from './afn-report-sync'

export const STALE_AFTER_MS = 6 * 60 * 60 * 1000
export const FAILURE_THRESHOLD = 3
export const REALERT_AFTER_MS = 12 * 60 * 60 * 1000
/** A stale stream that advanced this recently is "catching up", not stuck. */
const ADVANCING_WITHIN_MS = 90 * 60 * 1000

export interface Problem {
  key: string
  accountId: string
  sellerId: string
  stream: string
  kind: 'stale' | 'catching-up' | 'never-ran' | 'failing'
  message: string
}

export function formatEt(d: Date | null): string {
  if (!d) return 'never'
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(d)
}

function hoursAgo(d: Date, nowMs: number): string {
  return `${((nowMs - d.getTime()) / 3_600_000).toFixed(1)}h`
}

export function evaluateSyncHealth(health: StreamHealth[], nowMs: number): Problem[] {
  const problems: Problem[] = []
  for (const h of health) {
    const label = `${h.stream} (${h.sellerId})`
    const staleKey = `${h.accountId}:${h.stream}:stale`
    if (!h.dataCurrentThrough) {
      problems.push({ key: staleKey, accountId: h.accountId, sellerId: h.sellerId, stream: h.stream, kind: 'never-ran',
        message: `${label}: has never run (no sync cursor yet).` })
    } else if (nowMs - h.dataCurrentThrough.getTime() > STALE_AFTER_MS) {
      const advancing = !!h.lastAdvancedAt && nowMs - h.lastAdvancedAt.getTime() <= ADVANCING_WITHIN_MS
      problems.push({
        key: staleKey, accountId: h.accountId, sellerId: h.sellerId, stream: h.stream,
        kind: advancing ? 'catching-up' : 'stale',
        message: advancing
          ? `${label}: catching up (backfill/recovery in progress). Data current through ${formatEt(h.dataCurrentThrough)} (${hoursAgo(h.dataCurrentThrough, nowMs)} behind); last advanced ${formatEt(h.lastAdvancedAt)}. No action needed unless it stops advancing.`
          : `${label}: STALE — data current through ${formatEt(h.dataCurrentThrough)} (${hoursAgo(h.dataCurrentThrough, nowMs)} behind); last advanced ${formatEt(h.lastAdvancedAt)}.`,
      })
    }
    if (h.consecutiveFailures >= FAILURE_THRESHOLD) {
      problems.push({ key: `${h.accountId}:${h.stream}:failing`, accountId: h.accountId, sellerId: h.sellerId, stream: h.stream, kind: 'failing',
        message: `${label}: ${h.consecutiveFailures} consecutive failures. Last error: ${h.lastError ?? '(none recorded)'}` })
    }
  }
  return problems
}

export interface LastAlert { at: Date; keys: string[] | null }

/** Alert if there are problems and (no prior alert, a new problem key, or 12h passed). */
export function shouldAlert(problems: Problem[], last: LastAlert | null, nowMs: number): boolean {
  if (problems.length === 0) return false
  if (!last) return true
  if (nowMs - last.at.getTime() >= REALERT_AFTER_MS) return true
  if (last.keys === null) return false // unknown keys: fall back to time-based suppression
  return problems.some(p => !last.keys!.includes(p.key))
}

export function renderAlertEmail(problems: Problem[], nowMs: number): { subject: string; html: string } {
  const onlyCatchingUp = problems.every(p => p.kind === 'catching-up')
  const subject = onlyCatchingUp
    ? 'FBA sales sync is catching up (data behind, progressing)'
    : `FBA sales sync needs attention: ${problems.length} problem${problems.length === 1 ? '' : 's'}`
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const html = `<p>Sync watchdog check at ${esc(formatEt(new Date(nowMs)))}:</p>
<ul>${problems.map(p => `<li>${esc(p.message)}</li>`).join('')}</ul>
<p>FBA Sales figures after the "data current through" time are incomplete until this clears.
Details: Cron Status panel (sync-fba-orders) and the amazon_sync_cursors table.</p>
<p>Repeats of the same problems are suppressed for 12 hours; a new problem alerts immediately.</p>`
  return { subject, html }
}

// ─── I/O ─────────────────────────────────────────────────────────────────────

export interface WatchdogDeps {
  loadAccounts(): Promise<{ id: string; sellerId: string }[]>
  loadCursors(accountIds: string[]): Promise<CursorState[]>
  loadLastAlert(): Promise<LastAlert | null>
  sendEmail(msg: { subject: string; html: string }): Promise<void>
  now(): number
}

export interface WatchdogResult {
  alertSent: boolean
  alertKeys: string[]
  problems: number
  cursorLoadError?: string
}

export async function runSyncWatchdog(deps: WatchdogDeps): Promise<WatchdogResult> {
  const now = deps.now()
  const accounts = await deps.loadAccounts()
  let cursors: CursorState[] = []
  let cursorLoadError: string | undefined
  try {
    cursors = await deps.loadCursors(accounts.map(a => a.id))
  } catch (e) {
    // e.g. the migration hasn't been applied: report every stream as never-ran.
    cursorLoadError = e instanceof Error ? e.message : String(e)
  }
  const problems = evaluateSyncHealth(buildStreamHealth(accounts, cursors), now)
  if (cursorLoadError) {
    problems.push({ key: 'cursor-table:error', accountId: '-', sellerId: '-', stream: '-', kind: 'failing',
      message: `Could not read amazon_sync_cursors: ${cursorLoadError.slice(0, 300)}` })
  }
  const last = await deps.loadLastAlert()
  const keys = problems.map(p => p.key)
  if (!shouldAlert(problems, last, now)) {
    return { alertSent: false, alertKeys: keys, problems: problems.length, ...(cursorLoadError ? { cursorLoadError } : {}) }
  }
  await deps.sendEmail(renderAlertEmail(problems, now))
  return { alertSent: true, alertKeys: keys, problems: problems.length, ...(cursorLoadError ? { cursorLoadError } : {}) }
}

/** Last successful alert = newest COMPLETED sync-watchdog run whose summary says alertSent. */
export async function loadLastWatchdogAlert(db: PrismaClient, nowMs: number): Promise<LastAlert | null> {
  const run = await db.cronRun.findFirst({
    where: {
      name: 'sync-watchdog', status: 'COMPLETED',
      summary: { contains: '"alertSent":true' },
      startedAt: { gte: new Date(nowMs - REALERT_AFTER_MS) },
    },
    orderBy: { startedAt: 'desc' },
    select: { startedAt: true, summary: true },
  })
  if (!run) return null
  try {
    const parsed = JSON.parse(run.summary ?? '') as { alertKeys?: unknown }
    return { at: run.startedAt, keys: Array.isArray(parsed.alertKeys) ? parsed.alertKeys.map(String) : null }
  } catch {
    return { at: run.startedAt, keys: null }
  }
}

/** For the FBA Sales page: committed freshness across all active accounts. */
export async function loadFbaFreshness(db: PrismaClient, nowMs: number): Promise<{
  ordersCurrentThrough: string | null
  shipmentsCurrentThrough: string | null
  stale: boolean
}> {
  const accounts = await db.amazonAccount.findMany({ where: { isActive: true }, select: { id: true, sellerId: true } })
  let cursors: CursorState[] = []
  try {
    cursors = await db.amazonSyncCursor.findMany({ where: { accountId: { in: accounts.map(a => a.id) }, stream: { in: AFN_STREAMS } } })
  } catch {
    cursors = []
  }
  const health = buildStreamHealth(accounts, cursors)
  const minOf = (stream: string): Date | null => {
    const rows = health.filter(h => h.stream === stream)
    if (rows.length === 0 || rows.some(h => !h.dataCurrentThrough)) return null
    return rows.reduce((m, h) => (h.dataCurrentThrough! < m ? h.dataCurrentThrough! : m), rows[0].dataCurrentThrough!)
  }
  const orders = minOf('afn-orders')
  const ships = minOf('afn-shipments')
  return {
    ordersCurrentThrough: orders?.toISOString() ?? null,
    shipmentsCurrentThrough: ships?.toISOString() ?? null,
    stale: !orders || nowMs - orders.getTime() > STALE_AFTER_MS,
  }
}
