'use client'
/**
 * Auto Process (scheduled auto-labeling) fulfillment UI.
 * Used by src/components/UnshippedOrders.tsx (desktop grid) and by the phone
 * page src/app/m/fulfillment/MobileFulfillment.tsx (the settings modal inside
 * its PhoneModal bottom-sheet frame, plus a tap-to-show skipped badge).
 *
 *  - useAutoProcessStatus(): lightweight enabled flag + live robot activity for
 *    every signed-in user (GET /api/auto-process/status), polled every ~4s while
 *    a cycle / label batch is active (15s idle-ON, 60s OFF or hidden), on tab
 *    focus, at the next 15-minute slot and right after midnight America/New_York,
 *    so the regular browser ShipStation auto-refresh pauses while Auto Process
 *    is ON and resumes afterwards. Rendered by AutoProcessActivityStatus.
 *  - AutoProcessSettingsModal: admin-only master switch, per package preset
 *    rules and last run summary (GET/PUT /api/auto-process/settings).
 *  - AutoProcessOrderBadge: "Auto Processed" lightning bolt / "Skipped -
 *    requires manual processing" with the stored reason on hover.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Loader2, Plus, RefreshCcw, X, Zap } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import { nyNextMidnight } from '@/lib/auto-process/ny-time'
import type { AutoProcessActivity } from '@/lib/auto-process/activity'
import { AutoProcessActivityStatus } from './AutoProcessActivity'

// ─── Status hook (all fulfillment users) ──────────────────────────────────────

/** Poll cadence: fast while a cycle / label batch is active, slower when idle. */
const STATUS_POLL_ACTIVE_MS = 4_000
const STATUS_POLL_IDLE_ON_MS = 15_000
const STATUS_POLL_MS = 60_000 // OFF, or the tab is hidden

export function useAutoProcessStatus(): {
  enabled: boolean; loaded: boolean; activity: AutoProcessActivity | null
  refresh: () => void; setEnabled: (v: boolean) => void
} {
  const [enabled, setEnabled] = useState(false)
  const [loaded, setLoaded]   = useState(false)
  const [activity, setActivity] = useState<AutoProcessActivity | null>(null)

  const refresh = useCallback(() => {
    fetch('/api/auto-process/status', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then((d: { enabled?: boolean; activity?: AutoProcessActivity | null } | null) => {
        // On an error keep the last known value rather than flapping.
        if (d && typeof d.enabled === 'boolean') setEnabled(d.enabled)
        if (d && d.activity !== undefined) setActivity(d.activity ?? null)
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [])

  const active = !!activity?.active
  useEffect(() => {
    refresh()
    const ms = () => (document.visibilityState !== 'visible' ? STATUS_POLL_MS
      : active ? STATUS_POLL_ACTIVE_MS : enabled ? STATUS_POLL_IDLE_ON_MS : STATUS_POLL_MS)
    let id = window.setInterval(refresh, ms())
    const onVisible = () => {
      clearInterval(id)
      id = window.setInterval(refresh, ms())
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, active, enabled])

  // Catch the next 15-minute cycle as soon as it starts.
  const nextCycleAt = activity?.nextCycleAt ?? null
  useEffect(() => {
    if (!nextCycleAt) return
    const ms = Date.parse(nextCycleAt) - Date.now() + 6_000
    if (!(ms > 0) || ms > 2 ** 31 - 1) return
    const id = window.setTimeout(refresh, ms)
    return () => clearTimeout(id)
  }, [nextCycleAt, refresh])

  // Re-check just after the nightly America/New_York midnight auto-off so an
  // open grid resumes its saved auto-refresh promptly (the regular poll is the
  // backstop if the tab was asleep).
  useEffect(() => {
    if (!enabled) return
    const ms = nyNextMidnight().getTime() - Date.now() + 5_000
    if (ms <= 0 || ms > 2 ** 31 - 1) return
    const id = window.setTimeout(refresh, ms)
    return () => clearTimeout(id)
  }, [enabled, refresh])

  return { enabled, loaded, activity, refresh, setEnabled }
}

// ─── Per-order badge (desktop grid, Rate column) ──────────────────────────────

export function AutoProcessOrderBadge({ status, reason }: { status?: string | null; reason?: string | null }) {
  if (status === 'AUTO_PROCESSED') {
    return (
      <span title="Auto Processed — label batch started by Auto Process"
        className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 border border-emerald-300 text-emerald-700 px-1.5 py-0.5 text-[9px] font-semibold whitespace-nowrap">
        <Zap size={9} className="fill-emerald-400 text-emerald-600 shrink-0" /> Auto Processed
      </span>
    )
  }
  if (status === 'SKIPPED') {
    const why = reason?.trim() || 'No reason recorded'
    return (
      <span className="relative group inline-flex" title={`Skipped by Auto Process: ${why}`}>
        <span className="inline-flex items-center gap-0.5 rounded-full bg-orange-100 border border-orange-400 text-orange-700 px-1.5 py-0.5 text-[9px] font-semibold whitespace-nowrap cursor-help">
          <AlertTriangle size={9} className="shrink-0" /> Skipped
        </span>
        <span role="tooltip"
          className="pointer-events-none absolute right-0 top-full z-40 mt-1 w-64 whitespace-normal break-words rounded-lg bg-gray-900 px-2.5 py-2 text-left text-[11px] font-normal leading-snug text-white shadow-lg opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-opacity">
          <span className="block text-[10px] font-semibold uppercase tracking-wide text-orange-300 mb-0.5">Auto Process skipped this order</span>
          {why}
        </span>
      </span>
    )
  }
  return null
}

// ─── Admin settings modal ─────────────────────────────────────────────────────

interface PresetRule {
  packagePresetId: string
  name: string
  included: boolean
  maxRate: number | null
  allowedServices: string[]
}

interface RunSummary {
  candidates?: number
  presetsApplied?: number
  ordersRateShopped?: number
  rateShopFailures?: number
  ordersBatched?: number
  batchId?: string | null
  skipped?: number
  skipReasons?: Record<string, number>
  skippedOrders?: { orderId: string; amazonOrderId: string; olmNumber: number | null; category: string; reason: string }[]
  refreshMessage?: string | null
}

interface SettingsPayload {
  enabled: boolean
  enabledAt: string | null
  autoOffAt: string | null
  updatedBy: string | null
  running: boolean
  lastRun: { startedAt: string; finishedAt: string | null; status: string | null; error: string | null; summary: RunSummary | null } | null
  presets: PresetRule[]
  serviceOptions: { name: string; count: number }[]
}

const SKIP_LABELS: Record<string, string> = {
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

type Draft = Record<string, { included: boolean; maxRate: string; allowedServices: string[] }>

function toDraft(presets: PresetRule[]): Draft {
  const d: Draft = {}
  for (const p of presets) {
    d[p.packagePresetId] = {
      included:        p.included,
      maxRate:         p.maxRate != null ? p.maxRate.toFixed(2) : '',
      allowedServices: [...p.allowedServices],
    }
  }
  return d
}

const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '—')

export function AutoProcessSettingsModal({ onClose, onEnabledChange, activity }: {
  onClose: () => void
  onEnabledChange: (enabled: boolean) => void
  /** Live robot status from useAutoProcessStatus() (shown above the master switch). */
  activity?: AutoProcessActivity | null
}) {
  const [data, setData]         = useState<SettingsPayload | null>(null)
  const [loading, setLoading]   = useState(true)
  const [err, setErr]           = useState<string | null>(null)
  const [draft, setDraft]       = useState<Draft>({})
  const [dirty, setDirty]       = useState(false)
  const [saving, setSaving]     = useState(false)
  const [toggling, setToggling] = useState(false)
  const [customService, setCustomService] = useState('')
  const [extraServices, setExtraServices] = useState<string[]>([])
  const [showSkipped, setShowSkipped]     = useState(false)

  const load = useCallback(async (opts: { keepDraft?: boolean } = {}) => {
    setLoading(true); setErr(null)
    try {
      const res = await fetch('/api/auto-process/settings', { cache: 'no-store' })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? `HTTP ${res.status}`)
      setData(d)
      if (!opts.keepDraft) { setDraft(toDraft(d.presets)); setDirty(false) }
      onEnabledChange(d.enabled)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load Auto Process settings')
    } finally {
      setLoading(false)
    }
  }, [onEnabledChange])

  useEffect(() => { load() }, [load])

  const services = useMemo(() => {
    const names = new Set<string>()
    for (const s of data?.serviceOptions ?? []) names.add(s.name)
    for (const s of extraServices) names.add(s)
    for (const p of Object.values(draft)) for (const s of p.allowedServices) names.add(s)
    return Array.from(names)
  }, [data, extraServices, draft])
  const serviceCount = useMemo(
    () => new Map((data?.serviceOptions ?? []).map(s => [s.name, s.count])),
    [data],
  )

  function patch(id: string, p: Partial<Draft[string]>) {
    setDraft(d => ({ ...d, [id]: { ...d[id], ...p } }))
    setDirty(true)
  }

  function toggleService(id: string, name: string) {
    const cur = draft[id]?.allowedServices ?? []
    patch(id, { allowedServices: cur.includes(name) ? cur.filter(s => s !== name) : [...cur, name] })
  }

  async function put(body: object) {
    const res = await fetch('/api/auto-process/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const d = await res.json()
    if (!res.ok) throw new Error(d.error ?? `HTTP ${res.status}`)
    return d as SettingsPayload
  }

  async function toggleMaster() {
    if (!data) return
    const next = !data.enabled
    if (next && dirty && !confirm('You have unsaved preset changes. Turn Auto Process ON with the currently SAVED preset rules?')) return
    setToggling(true)
    try {
      const d = await put({ enabled: next })
      setData(d)
      onEnabledChange(d.enabled)
      toast.success(d.enabled ? 'Auto Process is ON — it turns off automatically at midnight ET' : 'Auto Process is OFF')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to update Auto Process')
    } finally {
      setToggling(false)
    }
  }

  async function savePresets() {
    if (!data) return
    const presets = []
    for (const p of data.presets) {
      const dr = draft[p.packagePresetId]
      if (!dr) continue
      const raw = dr.maxRate.trim().replace(/^\$/, '')
      const maxRate = raw === '' ? null : Number(raw)
      if (maxRate != null && (!Number.isFinite(maxRate) || maxRate < 0)) {
        toast.error(`Invalid max rate for "${p.name}"`)
        return
      }
      if (dr.included && maxRate == null) {
        toast.error(`Set a max rate for "${p.name}" (it is included in Auto Process)`)
        return
      }
      if (dr.included && dr.allowedServices.length === 0) {
        toast.error(`Pick at least one allowed shipping method for "${p.name}"`)
        return
      }
      presets.push({ packagePresetId: p.packagePresetId, included: dr.included, maxRate, allowedServices: dr.allowedServices })
    }
    setSaving(true)
    try {
      const d = await put({ presets })
      setData(d); setDraft(toDraft(d.presets)); setDirty(false)
      onEnabledChange(d.enabled)
      toast.success('Auto Process preset rules saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  function addCustomService() {
    const name = customService.trim()
    if (!name) return
    if (!services.includes(name)) setExtraServices(s => [...s, name])
    setCustomService('')
  }

  const last = data?.lastRun
  const sum = last?.summary ?? null
  const skipReasons = Object.entries(sum?.skipReasons ?? {}).filter(([, n]) => n > 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
            <Zap size={14} className="text-amber-500 fill-amber-300" /> Auto Process
            <span className="text-[10px] font-normal text-gray-400 ml-1">— every 15 min: apply presets → refresh ShipStation → wait 30s → rate shop → label batch</span>
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={14} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {loading && !data && <div className="flex items-center gap-2 text-xs text-gray-400 py-4"><RefreshCcw size={12} className="animate-spin" /> Loading…</div>}
          {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{err}</p>}

          {data && (
            <>
              {activity && <AutoProcessActivityStatus activity={activity} variant="card" />}

              {/* Master switch */}
              <div className={clsx('flex items-start justify-between gap-4 rounded-xl border px-4 py-3',
                data.enabled ? 'border-amber-300 bg-amber-50' : 'border-gray-200 bg-gray-50')}>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-gray-900">Master switch: {data.enabled ? 'ON' : 'OFF'}</p>
                  <p className="text-[11px] text-gray-500 leading-snug">
                    Only single-unit Amazon orders on the Unshipped tab that are Ship By Today are auto-labeled.
                    Turns itself <b>OFF at midnight (America/New_York)</b> every night and stays off until an admin turns it back on.
                    While ON, every browser&apos;s regular ShipStation auto-refresh is paused (its saved setting is kept).
                  </p>
                  <p className="text-[10px] text-gray-400">
                    {data.enabled && data.enabledAt ? <>Turned on {fmtTime(data.enabledAt)}{data.updatedBy ? ` by ${data.updatedBy}` : ''}. </> : null}
                    {data.autoOffAt ? <>Last midnight auto-off: {fmtTime(data.autoOffAt)}.</> : null}
                  </p>
                </div>
                <button onClick={toggleMaster} disabled={toggling} role="switch" aria-checked={data.enabled}
                  className={clsx('shrink-0 inline-flex items-center gap-2 h-9 px-4 rounded-xl text-xs font-semibold transition-colors disabled:opacity-60',
                    data.enabled ? 'bg-amber-500 text-white hover:bg-amber-600' : 'bg-white border border-gray-300 text-gray-700 hover:border-amber-400')}>
                  {toggling ? <Loader2 size={12} className="animate-spin" /> : <span className={clsx('h-2 w-2 rounded-full', data.enabled ? 'bg-white' : 'bg-gray-400')} />}
                  {data.enabled ? 'Turn OFF' : 'Turn ON'}
                </button>
              </div>

              {/* Per preset rules */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Package preset rules</h4>
                  <span className="text-[10px] text-gray-400">An order is auto-labeled only if its winning rate method is allowed AND the rate is ≤ the max.</span>
                </div>
                {data.presets.length === 0 && <p className="text-xs text-gray-400 italic">No package presets yet — create them in Package Presets.</p>}
                <div className="space-y-2">
                  {data.presets.map(p => {
                    const dr = draft[p.packagePresetId] ?? { included: false, maxRate: '', allowedServices: [] }
                    return (
                      <div key={p.packagePresetId} className={clsx('rounded-lg border px-3 py-2.5', dr.included ? 'border-amber-200 bg-amber-50/40' : 'border-gray-200 bg-gray-50/60')}>
                        <div className="flex flex-wrap items-center gap-4">
                          <label className="flex items-center gap-2 text-xs font-semibold text-gray-900 min-w-[180px] cursor-pointer">
                            <input type="checkbox" checked={dr.included} onChange={e => patch(p.packagePresetId, { included: e.target.checked })}
                              className="h-3.5 w-3.5 accent-amber-500" />
                            {p.name}
                          </label>
                          <label className="flex items-center gap-1.5 text-[11px] text-gray-600">
                            Max rate $
                            <input type="number" min={0} step="0.01" inputMode="decimal" value={dr.maxRate}
                              onChange={e => patch(p.packagePresetId, { maxRate: e.target.value })}
                              placeholder="0.00"
                              className="w-20 h-7 px-2 rounded-md border border-gray-300 text-xs tabular-nums outline-none focus:border-amber-400" />
                          </label>
                          <span className="text-[10px] text-gray-400">{dr.included ? 'Included in Auto Process' : 'Not included'}</span>
                        </div>
                        <div className="mt-2">
                          <p className="text-[10px] text-gray-500 mb-1">Allowed shipping methods (winning rate service):</p>
                          {services.length === 0 ? (
                            <p className="text-[10px] text-gray-400 italic">No rate-shopped service names found yet — add one below.</p>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {services.map(name => {
                                const on = dr.allowedServices.includes(name)
                                const n = serviceCount.get(name)
                                return (
                                  <button key={name} type="button" onClick={() => toggleService(p.packagePresetId, name)}
                                    aria-pressed={on}
                                    title={n ? `${n} Amazon order(s) have this as their saved winning rate service` : 'Saved / custom shipping method'}
                                    className={clsx('h-6 px-2 rounded-full border text-[10px] font-medium transition-colors',
                                      on ? 'border-amber-500 bg-amber-500 text-white' : 'border-gray-300 bg-white text-gray-600 hover:border-amber-400')}>
                                    {name}
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <input value={customService} onChange={e => setCustomService(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomService() } }}
                    placeholder="Add a shipping method name exactly as the rate shop stores it…"
                    className="flex-1 h-8 px-2.5 rounded-lg border border-gray-300 text-xs outline-none focus:border-amber-400" />
                  <button type="button" onClick={addCustomService}
                    className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-gray-300 text-xs text-gray-600 hover:border-amber-400">
                    <Plus size={12} /> Add method
                  </button>
                </div>
              </div>

              {/* Last run */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Last run</h4>
                  <button onClick={() => load({ keepDraft: true })} disabled={loading}
                    className="inline-flex items-center gap-1 text-[11px] text-gray-500 hover:text-gray-800 disabled:opacity-50">
                    <RefreshCcw size={11} className={clsx(loading && 'animate-spin')} /> Reload
                  </button>
                </div>
                {!last ? (
                  <p className="text-xs text-gray-400 italic">Auto Process has not run yet.</p>
                ) : (
                  <div className="rounded-lg border border-gray-200 px-3 py-2.5 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className={clsx('inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold',
                        last.status === 'COMPLETED' ? 'bg-green-100 text-green-700'
                          : last.status === 'RUNNING' ? 'bg-blue-100 text-blue-700'
                            : last.status === 'ABORTED' ? 'bg-gray-200 text-gray-700'
                              : 'bg-red-100 text-red-700')}>
                        {last.status ?? '—'}
                      </span>
                      <span className="text-gray-600">Started {fmtTime(last.startedAt)}</span>
                      <span className="text-gray-600">Finished {fmtTime(last.finishedAt)}</span>
                    </div>
                    {last.error && (
                      <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-md px-2 py-1.5">{last.error}</p>
                    )}
                    {sum && (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                          {[
                            ['Candidates', sum.candidates],
                            ['Presets applied', sum.presetsApplied],
                            ['Orders rate shopped', sum.ordersRateShopped],
                            ['Orders batched', sum.ordersBatched],
                            ['Skipped', sum.skipped],
                          ].map(([label, v]) => (
                            <div key={label as string} className="rounded-md bg-gray-50 border border-gray-100 px-2 py-1.5">
                              <p className="text-[10px] text-gray-500">{label}</p>
                              <p className="text-sm font-semibold text-gray-900 tabular-nums">{(v as number | undefined) ?? 0}</p>
                            </div>
                          ))}
                        </div>
                        {sum.batchId && <p className="text-[11px] text-gray-500">Label batch: <span className="font-mono">{sum.batchId}</span></p>}
                        {sum.refreshMessage && <p className="text-[11px] text-gray-500">ShipStation: {sum.refreshMessage}</p>}
                        {skipReasons.length > 0 && (
                          <div>
                            <p className="text-[10px] text-gray-500 mb-1">Skip reasons</p>
                            <div className="flex flex-wrap gap-1.5">
                              {skipReasons.map(([k, n]) => (
                                <span key={k} className="rounded-full bg-orange-50 border border-orange-200 text-orange-700 px-2 py-0.5 text-[10px]">
                                  {SKIP_LABELS[k] ?? k}: {n}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {(sum.skippedOrders?.length ?? 0) > 0 && (
                          <div>
                            <button onClick={() => setShowSkipped(s => !s)} className="text-[11px] text-blue-600 hover:underline">
                              {showSkipped ? 'Hide' : 'Show'} skipped orders ({sum.skippedOrders!.length})
                            </button>
                            {showSkipped && (
                              <ul className="mt-1 max-h-48 overflow-y-auto divide-y divide-gray-100 border border-gray-100 rounded-md">
                                {sum.skippedOrders!.map(o => (
                                  <li key={o.orderId} className="px-2 py-1 text-[11px] flex gap-2">
                                    <span className="font-mono text-gray-700 shrink-0">{o.olmNumber ? `OLM-${o.olmNumber}` : o.amazonOrderId}</span>
                                    <span className="text-gray-500">{o.reason}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t shrink-0">
          <span className="text-[11px] text-gray-400">{dirty ? 'Unsaved preset changes' : ' '}</span>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="h-8 px-3 rounded-lg border border-gray-300 text-xs text-gray-600 hover:bg-gray-50">Close</button>
            <button onClick={savePresets} disabled={!data || saving || !dirty}
              className="inline-flex items-center gap-1.5 h-8 px-4 rounded-lg bg-amber-500 text-white text-xs font-semibold hover:bg-amber-600 disabled:opacity-50">
              {saving && <Loader2 size={12} className="animate-spin" />} Save preset rules
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
