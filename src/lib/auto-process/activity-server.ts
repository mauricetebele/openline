/**
 * Auto Process live activity — server side.
 *
 *  - AutoProcessActivityReporter: used by the cycle to record its current
 *    phase. Best-effort and non-blocking: calls return immediately, writes are
 *    coalesced (at most one in flight; only the newest pending phase is
 *    written) and errors are logged, never thrown. Writes merge the `activity`
 *    key into the existing lastRunSummary JSONB (keeping the previous run's
 *    counts the settings panel shows while RUNNING) and only while this cycle
 *    still holds the run lock.
 *  - loadAutoProcessActivity: derives the reported activity for
 *    GET /api/auto-process/status.
 */
import type { AutoProcessSettings } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { nyNextMidnight } from './ny-time'
import { LOCK_STALE_MS, SETTINGS_ID } from './settings'
import {
  AUTO_PROCESS_PHASE_LABELS, fmtNyClock, nextAutoProcessCycleAt,
  type AutoProcessActivity, type AutoProcessPhase, type StoredAutoProcessActivity,
} from './activity'

/**
 * The cron route's maxDuration is 300s, so a cycle still "RUNNING" well past
 * that was killed (timeout / crash) even if its lock isn't stale yet.
 */
const CYCLE_MAX_DISPLAY_MS = 6 * 60_000

export class AutoProcessActivityReporter {
  private pending: StoredAutoProcessActivity | null = null
  private flushing: Promise<void> | null = null
  private current: StoredAutoProcessActivity | null = null
  private closed = false
  private warned = false

  constructor(private readonly token: string, private readonly cycleStartedAt: Date) {}

  /** Enter a phase (resets "since"). */
  phase(phase: AutoProcessPhase, detail: string | null = null, extra: { progress?: { done: number; total: number } | null; untilAt?: Date | null } = {}): void {
    const now = new Date().toISOString()
    this.queue({
      phase,
      phaseStartedAt: now,
      updatedAt:      now,
      cycleStartedAt: this.cycleStartedAt.toISOString(),
      detail,
      progress:       extra.progress ?? null,
      untilAt:        extra.untilAt?.toISOString() ?? null,
    })
  }

  /** Update detail/progress within the current phase (keeps "since"). */
  update(detail: string | null, progress: { done: number; total: number } | null = null): void {
    if (!this.current) return
    this.queue({ ...this.current, detail, progress, updatedAt: new Date().toISOString() })
  }

  /** Wait (bounded) for queued writes so they land before the final summary. */
  async close(maxWaitMs = 2_000): Promise<void> {
    this.closed = true
    this.pending = null
    if (!this.flushing) return
    await Promise.race([this.flushing, new Promise<void>(r => setTimeout(r, maxWaitMs))])
  }

  private queue(a: StoredAutoProcessActivity): void {
    if (this.closed) return
    this.current = a
    this.pending = a
    if (!this.flushing) this.flushing = this.flush()
  }

  private async flush(): Promise<void> {
    try {
      while (this.pending && !this.closed) {
        const a = this.pending
        this.pending = null
        try {
          await prisma.$executeRaw`
            UPDATE "auto_process_settings"
               SET "lastRunSummary" =
                     (CASE WHEN jsonb_typeof("lastRunSummary") = 'object' THEN "lastRunSummary" ELSE '{}'::jsonb END)
                     || jsonb_build_object('activity', ${JSON.stringify(a)}::jsonb)
             WHERE "id" = ${SETTINGS_ID} AND "lockToken" = ${this.token}`
        } catch (e) {
          if (!this.warned) { this.warned = true; console.warn('[AutoProcess] could not record activity (ignored):', e) }
        }
      }
    } finally {
      this.flushing = null
    }
  }
}

function storedActivity(s: AutoProcessSettings): StoredAutoProcessActivity | null {
  const sum = s.lastRunSummary
  if (!sum || typeof sum !== 'object' || Array.isArray(sum)) return null
  const a = (sum as Record<string, unknown>).activity as StoredAutoProcessActivity | undefined
  if (!a || typeof a !== 'object' || typeof a.phase !== 'string' || !(a.phase in AUTO_PROCESS_PHASE_LABELS)) return null
  // Only the activity written by the cycle that is currently recorded as running.
  if (!s.lastRunStartedAt || a.cycleStartedAt !== s.lastRunStartedAt.toISOString()) return null
  return a
}

function lastSummaryCounts(s: AutoProcessSettings): { ordersBatched: number | null; skipped: number | null } {
  const sum = s.lastRunSummary as Record<string, unknown> | null
  if (!sum || typeof sum !== 'object' || s.lastRunStatus === 'RUNNING') return { ordersBatched: null, skipped: null }
  return {
    ordersBatched: typeof sum.ordersBatched === 'number' ? sum.ordersBatched : null,
    skipped:       typeof sum.skipped === 'number' ? sum.skipped : null,
  }
}

/** Newest label batch started by Auto Process that is still PENDING/RUNNING. Never throws. */
async function activeAutoBatch() {
  try {
    const run = await prisma.autoProcessRun.findFirst({
      where:   { labelBatch: { is: { status: { in: ['PENDING', 'RUNNING'] } } } },
      orderBy: { startedAt: 'desc' },
      select:  {
        labelBatch: {
          select: {
            id: true, status: true, totalOrders: true, completed: true, failed: true, createdAt: true,
            items: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 },
          },
        },
      },
    })
    return run?.labelBatch ?? null
  } catch (e) {
    console.error('[AutoProcess] status: could not load active batch:', e)
    return null
  }
}

export async function loadAutoProcessActivity(s: AutoProcessSettings, now: Date = new Date()): Promise<AutoProcessActivity> {
  const batch = await activeAutoBatch()
  const stored = storedActivity(s)
  const counts = lastSummaryCounts(s)
  const lastRun: AutoProcessActivity['lastRun'] = s.lastRunStartedAt ? {
    status:     s.lastRunStatus,
    startedAt:  s.lastRunStartedAt.toISOString(),
    finishedAt: s.lastRunFinishedAt?.toISOString() ?? null,
    ...counts,
  } : null

  const base: AutoProcessActivity = {
    state: 'off', active: false, phase: null, label: '', detail: null, since: null, untilAt: null,
    progress: null, batchId: null, nextCycleAt: null, nextCycleTurnsOff: false, error: null,
    lastRun, checkedAt: now.toISOString(),
  }
  const batchProgress = batch ? {
    done: batch.completed + batch.failed, total: batch.totalOrders, completed: batch.completed, failed: batch.failed,
  } : null

  // ── A cycle is running (and its lock is live) ──────────────────────────────
  const nowMs = now.getTime()
  const lastSign = Math.max(s.lockedAt?.getTime() ?? 0, stored ? Date.parse(stored.updatedAt) || 0 : 0)
  const runningFlag = s.lastRunStatus === 'RUNNING'
  const lockLive = s.lockToken != null && lastSign > 0 && nowMs - lastSign < LOCK_STALE_MS
  const withinBudget = s.lastRunStartedAt != null && nowMs - s.lastRunStartedAt.getTime() < CYCLE_MAX_DISPLAY_MS
  if (runningFlag && lockLive && withinBudget) {
    const phase = stored?.phase ?? 'applying_presets'
    const useBatch = phase === 'buying_labels' || phase === 'flagging_skipped'
    return {
      ...base,
      state:    'working',
      active:   true,
      phase,
      label:    AUTO_PROCESS_PHASE_LABELS[phase],
      detail:   stored?.detail ?? 'Starting the cycle…',
      since:    stored?.phaseStartedAt ?? s.lastRunStartedAt?.toISOString() ?? null,
      untilAt:  stored?.untilAt ?? null,
      progress: useBatch && batchProgress ? batchProgress : stored?.progress ?? null,
      batchId:  batch?.id ?? null,
    }
  }

  // ── Cycle done; its label batch is still buying labels ─────────────────────
  if (batch && batchProgress) {
    const lastTouch = batch.items[0]?.updatedAt ?? null
    return {
      ...base,
      state:    'buying_labels',
      active:   true,
      phase:    'buying_labels',
      label:    AUTO_PROCESS_PHASE_LABELS.buying_labels,
      detail:   batch.status === 'PENDING'
        ? `Label batch queued — ${batchProgress.total} order${batchProgress.total === 1 ? '' : 's'}`
        : `${batchProgress.done} of ${batchProgress.total} labels done${batch.failed ? ` (${batch.failed} failed)` : ''}` +
          (lastTouch && batchProgress.done > 0 ? ` · last update ${fmtNyClock(lastTouch, true)}` : ''),
      since:    batch.createdAt.toISOString(),
      progress: batchProgress,
      batchId:  batch.id,
    }
  }

  // ── Idle states ────────────────────────────────────────────────────────────
  if (!s.enabled) {
    return {
      ...base,
      state:  'off',
      label:  'Auto Process is off',
      detail: s.autoOffAt && (!s.enabledAt || s.autoOffAt > s.enabledAt) ? 'Turned off automatically at midnight ET' : null,
      since:  s.autoOffAt && (!s.enabledAt || s.autoOffAt > s.enabledAt) ? s.autoOffAt.toISOString() : null,
    }
  }

  const next = nextAutoProcessCycleAt(now)
  const idle = {
    ...base,
    nextCycleAt:       next.toISOString(),
    nextCycleTurnsOff: next.getTime() >= nyNextMidnight(now).getTime(),
  }

  if (runningFlag) {
    // RUNNING but the lock is stale / gone or the cycle outlived its time budget.
    const where = stored ? ` during "${AUTO_PROCESS_PHASE_LABELS[stored.phase]}"` : ''
    return {
      ...idle,
      state:  'stalled',
      label:  'Last cycle stopped unexpectedly',
      detail: `The cycle started ${fmtNyClock(s.lastRunStartedAt)} stopped responding${where} (crashed or timed out).`,
      since:  stored?.updatedAt ?? s.lockedAt?.toISOString() ?? s.lastRunStartedAt?.toISOString() ?? null,
    }
  }
  if (s.lastRunStatus === 'FAILED' || s.lastRunStatus === 'ABORTED') {
    return {
      ...idle,
      state:  s.lastRunStatus === 'FAILED' ? 'last_failed' : 'last_aborted',
      label:  s.lastRunStatus === 'FAILED' ? 'Last cycle failed' : 'Last cycle was stopped',
      error:  s.lastRunError,
      detail: s.lastRunError,
      since:  s.lastRunFinishedAt?.toISOString() ?? null,
    }
  }
  return {
    ...idle,
    state: 'waiting',
    label: 'Idle',
    since: s.lastRunFinishedAt?.toISOString() ?? s.enabledAt?.toISOString() ?? null,
  }
}
