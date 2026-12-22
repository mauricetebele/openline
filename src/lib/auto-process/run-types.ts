/**
 * Auto Process run record shapes — pure types/constants (no DB imports) so the
 * cycle (server) and the Shipping Batches tab (client) share them.
 *
 * Stored on auto_process_runs.summary / auto_process_runs.decisions (JSONB).
 */

export type SkipCategory =
  | 'multi_unit'
  | 'no_default_preset'
  | 'preset_not_enabled'
  | 'manual_preset'
  | 'price_mistake'
  | 'rate_shop_failed'
  | 'method_not_allowed'
  | 'over_max_rate'
  | 'not_batchable'

export const SKIP_CATEGORY_LABELS: Record<SkipCategory, string> = {
  multi_unit:         'More than one unit',
  no_default_preset:  'No default package preset',
  preset_not_enabled: 'Package preset not enabled for auto process',
  manual_preset:      'Package preset applied by hand',
  price_mistake:      'Possible price mistake',
  rate_shop_failed:   'Rate shop failed',
  method_not_allowed: 'Shipping method not allowed',
  over_max_rate:      'Over max rate',
  not_batchable:      'Not batchable',
}

export type AutoProcessRunStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'ABORTED'

/** Cycle-level counts (same fields as the settings panel's last-run summary). */
export interface AutoProcessRunSummary {
  candidates:        number
  presetsApplied:    number
  ordersRateShopped: number
  rateShopFailures:  number
  ordersBatched:     number
  batchId:           string | null
  skipped:           number
  skipReasons:       Partial<Record<SkipCategory, number>>
  /** Capped list kept for the settings panel; the full per-order record is in decisions. */
  skippedOrders:     { orderId: string; amazonOrderId: string; olmNumber: number | null; category: SkipCategory; reason: string }[]
  refreshMessage?:   string | null
  /** ShipStation refresh step result. */
  refresh?:          { ok: boolean; message: string | null } | null
}

/**
 * Final outcome of one order in one cycle.
 *  batched   — included in the cycle's label batch
 *  skipped   — evaluated, not auto-labeled, flagged SKIPPED (needs manual processing)
 *  not_flagged — a skip was decided but the order had already left the queue
 *                (labeled / batched / moved off Unshipped) so it was not flagged
 *  pending   — cycle stopped (refresh failed / aborted / error) before deciding
 *  left_queue — left the candidate set mid-cycle before a decision
 */
export type AutoProcessOrderOutcome = 'batched' | 'skipped' | 'not_flagged' | 'pending' | 'left_queue'

/** Where the order's package preset came from. */
export type AutoProcessPresetSource = 'auto_applied' | 'already_present' | 'manual' | 'none'

/** One order's decision trail within one cycle. */
export interface AutoProcessOrderDecision {
  orderId:        string
  amazonOrderId:  string
  olmNumber:      number | null
  qty:            number | null
  presetId:       string | null
  presetName:     string | null
  /**
   * auto_applied    — Auto Process applied it this cycle (step 1)
   * already_present — applied by Auto Process in an earlier cycle
   * manual          — applied by a person (never auto-labeled)
   * none            — no preset
   */
  presetSource:   AutoProcessPresetSource
  /** Preset's Auto Process rules at decision time. */
  presetIncluded: boolean | null
  maxRate:        number | null
  allowedServices: string[] | null
  rateShopped:    boolean
  rateAmount:     number | null
  rateCarrier:    string | null
  rateService:    string | null
  rateError:      string | null
  outcome:        AutoProcessOrderOutcome
  skipCategory:   SkipCategory | null
  skipReason:     string | null
  /** Ordered human-readable steps: how the cycle reasoned about this order. */
  trail:          string[]
}

export const OUTCOME_LABELS: Record<AutoProcessOrderOutcome, string> = {
  batched:     'Batched',
  skipped:     'Skipped',
  not_flagged: 'Not flagged',
  pending:     'Not decided',
  left_queue:  'Left queue',
}

export const PRESET_SOURCE_LABELS: Record<AutoProcessPresetSource, string> = {
  auto_applied:    'Applied by Auto Process',
  already_present: 'Already present (Auto Process, earlier cycle)',
  manual:          'Already present (applied by hand)',
  none:            'None',
}

/** Lightweight run info included with each label batch in the batches list. */
export interface AutoProcessRunBrief {
  id:         string
  status:     AutoProcessRunStatus
  startedAt:  string
  finishedAt: string | null
  error:      string | null
  summary:    AutoProcessRunSummary | null
}

/** Full run record (detail endpoint), with live label purchase results. */
export interface AutoProcessRunDetail extends AutoProcessRunBrief {
  labelBatchId: string | null
  decisions:    AutoProcessOrderDecision[]
  /** orderId → label purchase result for the linked batch (from label_batch_items). */
  labelResults: Record<string, { status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'; error: string | null }>
}

export type LabelBatchStatusValue = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'

/** Label batch started by an Auto Process cycle, with live progress (feed endpoint). */
export interface AutoProcessFeedBatch {
  id:          string
  status:      LabelBatchStatusValue
  isTest:      boolean
  totalOrders: number
  completed:   number
  failed:      number
  createdAt:   string
  completedAt: string | null
  items: { id: string; orderId: string; status: LabelBatchStatusValue; error: string | null; amazonOrderId: string; olmNumber: number | null }[]
}

/**
 * One Auto Process cycle in /api/auto-process/feed (the phone "Auto Shipping
 * Batches" view): either a cycle that started a label batch, or one that did not.
 */
export type AutoProcessFeedEntry =
  | { kind: 'batch'; run: AutoProcessRunBrief; batch: AutoProcessFeedBatch }
  | { kind: 'run'; run: AutoProcessRunBrief }
