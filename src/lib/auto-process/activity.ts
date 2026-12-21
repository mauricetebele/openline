/**
 * Auto Process live activity ("what is the robot doing right now") — pure
 * types/helpers shared by the cycle (writer), GET /api/auto-process/status
 * (reader) and the fulfillment UI. No DB imports.
 *
 * While a cycle runs, it records its current phase under the `activity` key of
 * auto_process_settings.lastRunSummary (existing JSONB column — no migration).
 * The final summary written at the end of the cycle replaces it, so the key is
 * only ever trusted while lastRunStatus = 'RUNNING' for the same cycle start.
 */

export type AutoProcessPhase =
  | 'applying_presets'
  | 'refreshing_shipstation'
  | 'waiting_after_refresh'
  | 'rate_shopping'
  | 'checking_qualifying'
  | 'creating_batch'
  | 'buying_labels'
  | 'flagging_skipped'

export const AUTO_PROCESS_PHASE_LABELS: Record<AutoProcessPhase, string> = {
  applying_presets:       'Applying default package presets',
  refreshing_shipstation: 'Refreshing ShipStation',
  waiting_after_refresh:  'Waiting 30 seconds after the ShipStation refresh',
  rate_shopping:          'Shopping rates',
  checking_qualifying:    'Checking which orders qualify',
  creating_batch:         'Creating the label batch',
  buying_labels:          'Buying labels',
  flagging_skipped:       'Flagging skipped orders for manual processing',
}

/** Shape stored in lastRunSummary.activity by the running cycle. */
export interface StoredAutoProcessActivity {
  phase:          AutoProcessPhase
  /** When this phase began (progress updates within a phase keep it). */
  phaseStartedAt: string
  /** Last write — doubles as a liveness heartbeat. */
  updatedAt:      string
  /** = auto_process_settings.lastRunStartedAt of the cycle that wrote it. */
  cycleStartedAt: string
  detail:         string | null
  progress:       { done: number; total: number } | null
  /** Phase is expected to end at this time (the 30-second wait). */
  untilAt?:       string | null
}

export type AutoProcessActivityState =
  | 'working'       // a cycle is running right now (phase from the cycle)
  | 'buying_labels' // cycle finished; its label batch is still PENDING/RUNNING
  | 'waiting'       // ON and idle — next 15-minute cycle at nextCycleAt
  | 'last_failed'   // ON; the last cycle FAILED (error) — next cycle at nextCycleAt
  | 'last_aborted'  // ON; the last cycle was stopped (switch off / lock lost)
  | 'stalled'       // ON; the last cycle crashed / timed out (stale lock)
  | 'off'           // master switch OFF

export interface AutoProcessActivity {
  state:       AutoProcessActivityState
  /** A cycle or label batch is in progress — poll fast. */
  active:      boolean
  phase:       AutoProcessPhase | null
  label:       string
  detail:      string | null
  /** When the current activity began (ISO). */
  since:       string | null
  untilAt:     string | null
  /** Label batch progress (completed + failed of totalOrders), or phase progress (rate shop). */
  progress:    { done: number; total: number; completed?: number; failed?: number } | null
  batchId:     string | null
  /** Next 15-minute cron slot (ISO) while ON and idle. */
  nextCycleAt: string | null
  /** The next slot is midnight America/New_York — that invocation turns Auto Process off. */
  nextCycleTurnsOff: boolean
  error:       string | null
  lastRun:     { status: string | null; startedAt: string | null; finishedAt: string | null; ordersBatched: number | null; skipped: number | null } | null
  checkedAt:   string
}

export const CRON_INTERVAL_MS = 15 * 60_000

/** Next :00/:15/:30/:45 strictly after `now` (cron `*\/15 * * * *`; ET offsets are whole hours). */
export function nextAutoProcessCycleAt(now: Date = new Date()): Date {
  return new Date((Math.floor(now.getTime() / CRON_INTERVAL_MS) + 1) * CRON_INTERVAL_MS)
}

/** "10:45 AM ET" style clock in America/New_York. */
export function fmtNyClock(iso: string | Date | null | undefined, withSeconds = false): string {
  if (!iso) return '—'
  const d = typeof iso === 'string' ? new Date(iso) : iso
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleTimeString('en-US', {
    timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
  }) + ' ET'
}
