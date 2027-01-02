/**
 * Cron run tracking + registry — powers the Cron Status panel.
 *
 * `runCron(name, fn)` wraps a cron's work: it records a CronRun (RUNNING →
 * COMPLETED/FAILED), times it, and lets the work report progress/summary.
 *
 * CRON_REGISTRY mirrors the schedules in vercel.json so the panel can list every
 * cron (even never-run ones) and compute the next scheduled fire time.
 */
import { prisma } from '@/lib/prisma'

export interface CronRunHandle {
  id: string
  /** Update the progress bar + status line while running. */
  progress: (current: number, total?: number | null, detail?: string) => Promise<void>
  /** Set a short detail/status line without touching progress counters. */
  setDetail: (detail: string) => Promise<void>
}

/** Vercel function limit used when a route doesn't say otherwise (all our crons use 300s). */
export const DEFAULT_MAX_DURATION_SEC = 300
/** Grace after maxDuration before a RUNNING row is presumed killed. */
const STALE_GRACE_MS = 60_000
export const KILLED_MESSAGE = 'Killed or timed out: still RUNNING after maxDuration + 60s (the function was most likely killed by the platform)'

/**
 * Mark RUNNING cron_runs older than maxDuration + 60s as FAILED. A function that
 * Vercel kills never reaches its catch block, so without this sweep its row
 * stays RUNNING forever and the run never shows as failed.
 * `name` limits the sweep to one cron; omit it to sweep all of them.
 */
export async function sweepStaleCronRuns(opts: { name?: string; maxDurationSec?: number; now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date()
  const cutoff = new Date(now.getTime() - (opts.maxDurationSec ?? DEFAULT_MAX_DURATION_SEC) * 1000 - STALE_GRACE_MS)
  const r = await prisma.cronRun.updateMany({
    where: { status: 'RUNNING', startedAt: { lt: cutoff }, ...(opts.name ? { name: opts.name } : {}) },
    data: { status: 'FAILED', completedAt: now, error: KILLED_MESSAGE },
  })
  return r.count
}

export async function runCron<T>(
  name: string,
  fn: (run: CronRunHandle) => Promise<T>,
  opts?: { trigger?: string; summarize?: (result: T) => string; maxDurationSec?: number },
): Promise<T> {
  // Close out this cron's own killed runs first, so its history is truthful even
  // if the watchdog isn't running.
  await sweepStaleCronRuns({ name, maxDurationSec: opts?.maxDurationSec }).catch(() => {})
  const run = await prisma.cronRun.create({
    data: { name, status: 'RUNNING', trigger: opts?.trigger ?? 'cron' },
  })
  // Every write below is conditional on the row still being RUNNING: once a
  // row has been swept to FAILED (presumed killed), a late finish must not flip
  // it back to COMPLETED or overwrite the sweep's error.
  const handle: CronRunHandle = {
    id: run.id,
    progress: async (current, total, detail) => {
      await prisma.cronRun.updateMany({
        where: { id: run.id, status: 'RUNNING' },
        data: {
          progressCurrent: current,
          ...(total != null ? { progressTotal: total } : {}),
          ...(detail ? { detail } : {}),
        },
      }).catch(() => {})
    },
    setDetail: async (detail) => {
      await prisma.cronRun.updateMany({ where: { id: run.id, status: 'RUNNING' }, data: { detail } }).catch(() => {})
    },
  }
  const start = Date.now()
  try {
    const result = await fn(handle)
    await prisma.cronRun.updateMany({
      where: { id: run.id, status: 'RUNNING' },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        durationMs: Date.now() - start,
        summary: opts?.summarize ? opts.summarize(result).slice(0, 2000) : safeSummary(result),
      },
    }).catch(() => {})
    return result
  } catch (err) {
    await prisma.cronRun.updateMany({
      where: { id: run.id, status: 'RUNNING' },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        durationMs: Date.now() - start,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 2000),
      },
    }).catch(() => {})
    throw err
  }
}

function safeSummary(result: unknown): string | null {
  if (result == null) return null
  try {
    const s = typeof result === 'string' ? result : JSON.stringify(result)
    return s.slice(0, 2000)
  } catch { return null }
}

// ─── Registry (mirrors vercel.json "crons") ──────────────────────────────────
export interface CronDef { name: string; schedule: string; description: string }

export const CRON_REGISTRY: CronDef[] = [
  { name: 'sync-orders',              schedule: '*/10 * * * *',  description: 'Sync Amazon MFN + BackMarket orders' },
  { name: 'enrich-shipstation',       schedule: '5,15,25,35,45,55 * * * *', description: 'Fill MFN ssOrderId/address from ShipStation (capped, rotating)' },
  { name: 'sync-watchdog',            schedule: '13,43 * * * *', description: 'Alert by email when FBA sync data is stale or failing' },
  { name: 'push-qty',                 schedule: '*/10 * * * *',  description: 'Push available quantity to marketplaces' },
  { name: 'refresh-pricing',          schedule: '*/30 * * * *',  description: 'Refresh live price + Buy Box / BackBox' },
  { name: 'backup-db',                schedule: '0 0 * * *',     description: 'Nightly database backup' },
  { name: 'import',                   schedule: '',              description: 'Refund import (retired)' },
  { name: 'sync-fba-refunds',         schedule: '0 */6 * * *',   description: 'Sync FBA reimbursements' },
  { name: 'sync-fba-returns',         schedule: '0 8 * * *',     description: 'Sync FBA customer returns' },
  { name: 'sync-commissions',         schedule: '10 */6 * * *',  description: 'Sync marketplace commissions' },
  { name: 'reconcile-qty',            schedule: '0 0 * * *',     description: 'Reconcile inventory quantities' },
  { name: 'sync-fba-inventory',       schedule: '20 */6 * * *',  description: 'Sync FBA inventory levels' },
  { name: 'sync-replacements',        schedule: '30 */6 * * *',  description: 'Sync free-replacement orders' },
  { name: 'sync-fba-orders',          schedule: '7,22,37,52 * * * *', description: 'Sync FBA (AFN) orders + ship dates via Reports API (bounded steps)' },
  { name: 'sync-mfn-returns',         schedule: '0 6 * * *',     description: 'Sync MFN returns' },
  { name: 'mfn-needs-label-alert',    schedule: '0 */12 * * *',  description: 'Alert: MFN returns needing a return label' },
  { name: 'sync-transactions',        schedule: '50 */6 * * *',  description: 'Sync financial transactions' },
  { name: 'review-amazon-refunds',    schedule: '0 5 * * *',     description: 'Auto-review Amazon refunds' },
  { name: 'sync-competitive-offers',  schedule: '40 * * * *',    description: 'Sync competitive offers' },
  { name: 'listing-uptime',           schedule: '15,45 * * * *', description: 'Record Amazon listing uptime' },
  { name: 'resume-label-batches',     schedule: '* * * * *',     description: 'Resume any stalled/unfinished label batch (server-side)' },
  { name: 'auto-process-labels',      schedule: '*/15 * * * *',  description: 'Auto Process: apply presets, refresh ShipStation, rate shop + label batch (when ON)' },
]

// Next fire time (UTC, ms) for a 5-field cron expression, stepping minute-by-minute.
// Supports the minute/hour field forms used in vercel.json: star, step (star-slash-N),
// exact (M), and comma lists (M1,M2). Day-of-month / month / day-of-week are treated
// as star (all our crons use star there). Returns null for an empty/retired schedule.
export function nextCronFire(expr: string, fromMs: number): number | null {
  if (!expr || !expr.trim()) return null
  const parts = expr.trim().split(/\s+/)
  if (parts.length < 2) return null
  const [minField, hourField] = parts

  const matchField = (field: string, value: number, max: number): boolean => {
    if (field === '*') return true
    for (const token of field.split(',')) {
      if (token.startsWith('*/')) {
        const step = parseInt(token.slice(2), 10)
        if (step > 0 && value % step === 0) return true
      } else if (/^\d+$/.test(token)) {
        if (parseInt(token, 10) === value) return true
      }
      void max
    }
    return false
  }

  // Start from the next whole minute.
  const d = new Date(Math.ceil((fromMs + 1) / 60000) * 60000)
  for (let i = 0; i < 48 * 60; i++) { // search up to 48h ahead
    if (matchField(minField, d.getUTCMinutes(), 59) && matchField(hourField, d.getUTCHours(), 23)) {
      return d.getTime()
    }
    d.setUTCMinutes(d.getUTCMinutes() + 1)
  }
  return null
}
