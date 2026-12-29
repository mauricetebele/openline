'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { format, parseISO } from 'date-fns'
import {
  RefreshCcw, Loader2, Package, ExternalLink, TrendingUp, AlertTriangle,
  Truck, CalendarDays, ArrowLeft, Inbox, CheckCircle2, ChevronLeft, ChevronRight,
  ZoomOut, ZoomIn, Search, X, PackageCheck,
} from 'lucide-react'
import { clsx } from 'clsx'
import Link from 'next/link'
import ProcessReturnModal from '@/components/ProcessReturnModal'

interface ForecastReturn {
  id: string
  orderId: string
  item: string | null
  reason: string | null
  buyerComment: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  carrier: string | null
  trackingStatus: string | null
  estimatedDelivery: string | null
  tenderedAt: string | null
  value: number | null
  isOverdue: boolean
  processed: boolean
  unitsReturned: number
  unitsOrdered: number
}
interface ForecastDay {
  date: string
  dayIndex: number
  count: number
  totalValue: number
  overdueCount: number
  returns: ForecastReturn[]
}
interface ForecastData {
  generatedAt: string
  todayDate: string
  offset: number
  days: ForecastDay[]
  totalInbound: number
  refreshed?: number
  failed?: number
}

const SPANS = [7, 14, 30, 60] as const   // selectable day-span widths (zoom levels)

function statusInfo(status: string | null): { key: string; label: string; cls: string; dot: string } {
  if (!status) return { key: 'none', label: 'Not tracked', cls: 'text-gray-400 bg-gray-100 dark:bg-gray-800', dot: 'bg-gray-300 dark:bg-gray-600' }
  const s = status.toLowerCase()
  if (s.includes('delivered')) return { key: 'delivered', label: 'Delivered', cls: 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10', dot: 'bg-emerald-500' }
  if (s.includes('out for delivery')) return { key: 'ofd', label: 'Out for delivery', cls: 'text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-500/10', dot: 'bg-violet-500' }
  if (s.includes('transit') || s.includes('on the way') || s.includes('we have your package') || s.includes('dropped off'))
    return { key: 'transit', label: 'In transit', cls: 'text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-500/10', dot: 'bg-blue-500' }
  if (s.includes('ready for ups') || s.includes('label created')) return { key: 'ready', label: 'Ready for pickup', cls: 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10', dot: 'bg-amber-500' }
  if (s.includes('exception') || s.includes('delay')) return { key: 'exception', label: 'Exception', cls: 'text-orange-700 dark:text-orange-300 bg-orange-50 dark:bg-orange-500/10', dot: 'bg-orange-500' }
  return { key: 'other', label: status, cls: 'text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-800', dot: 'bg-gray-400' }
}

// ── SVG geometry ────────────────────────────────────────────────────────────
const VBW = 1000, VBH = 330
const PAD_L = 46, PAD_R = 26, PAD_T = 52, PAD_B = 56
const PLOT_W = VBW - PAD_L - PAD_R
const PLOT_H = VBH - PAD_T - PAD_B

/** Smooth path through points using Catmull-Rom → cubic Bézier. */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return ''
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`
  let d = `M ${pts[0].x} ${pts[0].y}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2] ?? p2
    const c1x = p1.x + (p2.x - p0.x) / 6
    const c1y = p1.y + (p2.y - p0.y) / 6
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = p2.y - (p3.y - p1.y) / 6
    d += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`
  }
  return d
}

function dayLabel(iso: string, todayDate: string | undefined): { top: string; sub: string } {
  const d = parseISO(iso)
  if (todayDate) {
    const today = parseISO(todayDate)
    const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000)
    if (diff === 0) return { top: 'Today', sub: format(d, 'MMM d') }
    if (diff === 1) return { top: 'Tomorrow', sub: format(d, 'MMM d') }
    if (diff === -1) return { top: 'Yesterday', sub: format(d, 'MMM d') }
  }
  return { top: format(d, 'EEE'), sub: format(d, 'MMM d') }
}

export default function MFNReturnsForecast() {
  const [data, setData] = useState<ForecastData | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [offset, setOffset] = useState(0)   // per-day shift of the window start
  const [span, setSpan] = useState<number>(7)   // number of days visible (zoom level)
  const [query, setQuery] = useState('')
  const [locating, setLocating] = useState(false)
  const [locateMsg, setLocateMsg] = useState<string | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [processRow, setProcessRow] = useState<ForecastReturn | null>(null)
  const pendingDateRef = useRef<string | null>(null)   // bucket date to select once data arrives
  const detailRef = useRef<HTMLDivElement | null>(null)

  const load = useCallback(async (off: number, sp: number) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/returns/forecast?days=${sp}&offset=${off}`)
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? 'Failed to load forecast')
      const d: ForecastData = await res.json()
      setData(d)
      // Default-select the first day that has returns, else day 0.
      const firstWith = d.days.find(x => x.count > 0)
      setSelectedIdx(firstWith ? firstWith.dayIndex : 0)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load forecast')
    } finally {
      setLoading(false)
    }
  }, [])

  const refresh = useCallback(async (off: number, sp: number) => {
    setRefreshing(true)
    setError(null)
    try {
      const res = await fetch('/api/returns/forecast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days: sp, offset: off }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? 'Refresh failed')
      const d: ForecastData = await res.json()
      setData(d)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Refresh failed')
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => { load(offset, span) }, [load, offset, span])

  // Search → jump to the return's delivery day and highlight its row.
  const locate = useCallback(async () => {
    const q = query.trim()
    if (!q) return
    setLocating(true)
    setLocateMsg(null)
    setHighlightId(null)
    try {
      const res = await fetch(`/api/returns/forecast/locate?q=${encodeURIComponent(q)}`)
      const d = await res.json()
      if (!res.ok || !d.found) { setLocateMsg(`No return found for “${q}”`); return }
      if (!d.landingDate) { setLocateMsg(`${d.orderId} has no delivery date yet — try “Refresh tracking”.`); return }
      const today = data?.todayDate ?? d.landingDate
      const off = Math.round((Date.parse(`${d.landingDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
      setHighlightId(d.id)
      pendingDateRef.current = d.landingDate
      setLocateMsg(d.multiple ? `Showing best match for “${q}” (${d.orderId})` : null)
      if (off === offset) {
        // Already in view — just re-select the day + highlight now.
        const idx = (data?.days ?? []).findIndex(x => x.date === d.landingDate)
        if (idx >= 0) setSelectedIdx(idx)
        pendingDateRef.current = null
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      } else {
        setOffset(off)   // triggers reload; the effect below finishes the jump
      }
    } catch {
      setLocateMsg('Search failed — try again.')
    } finally {
      setLocating(false)
    }
  }, [query, data, offset])

  // Once data for a jumped-to window arrives, select the matching day + scroll.
  useEffect(() => {
    if (!pendingDateRef.current || !data) return
    const idx = data.days.findIndex(x => x.date === pendingDateRef.current)
    if (idx >= 0) setSelectedIdx(idx)
    pendingDateRef.current = null
    const t = setTimeout(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
    return () => clearTimeout(t)
  }, [data])

  const days = data?.days ?? []
  const maxCount = Math.max(1, ...days.map(d => d.count))
  const selected = days[selectedIdx]

  const points = useMemo(() => days.map((d, i) => {
    const x = days.length <= 1 ? PAD_L + PLOT_W / 2 : PAD_L + (i / (days.length - 1)) * PLOT_W
    const y = PAD_T + PLOT_H - (d.count / maxCount) * PLOT_H
    return { x, y, d, i }
  }), [days, maxCount])

  const linePath = useMemo(() => smoothPath(points), [points])
  const areaPath = useMemo(() => {
    if (points.length === 0) return ''
    const base = PAD_T + PLOT_H
    return `${smoothPath(points)} L ${points[points.length - 1].x} ${base} L ${points[0].x} ${base} Z`
  }, [points])

  // Y gridlines (4 steps)
  const ySteps = 4
  const gridLines = Array.from({ length: ySteps + 1 }, (_, i) => {
    const val = Math.round((maxCount / ySteps) * (ySteps - i))
    const y = PAD_T + (PLOT_H / ySteps) * i
    return { y, val }
  })

  const totalWindow = days.reduce((s, d) => s + d.count, 0)
  const totalValue = days.reduce((s, d) => s + d.totalValue, 0)
  const overdue = days.reduce((s, d) => s + d.overdueCount, 0)
  const peak = days.reduce<ForecastDay | null>((m, d) => (!m || d.count > m.count ? d : m), null)

  const rangeLabel = days.length
    ? `${format(parseISO(days[0].date), 'MMM d')} – ${format(parseISO(days[days.length - 1].date), 'MMM d')}`
    : ''
  const windowTitle = offset === 0
    ? 'Starting today'
    : `shifted ${Math.abs(offset)} day${Math.abs(offset) === 1 ? '' : 's'} ${offset < 0 ? 'back' : 'forward'}`

  const spanIdx = Math.max(0, SPANS.indexOf(span as typeof SPANS[number]))
  const canZoomOut = spanIdx < SPANS.length - 1
  const canZoomIn = spanIdx > 0
  const zoomOut = () => setSpan(SPANS[Math.min(SPANS.length - 1, spanIdx + 1)])
  const zoomIn = () => setSpan(SPANS[Math.max(0, spanIdx - 1)])
  // On wide spans, thin the x-axis labels and count bubbles so they don't collide.
  const labelEvery = Math.max(1, Math.ceil(days.length / 11))

  return (
    <div className="flex flex-col h-full overflow-y-auto bg-gray-50/60 dark:bg-gray-950">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3 px-6 py-4 border-b bg-white dark:bg-gray-900 dark:border-gray-800">
        <Link
          href="/returns"
          className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg font-medium text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
        >
          <ArrowLeft size={14} /> Returns
        </Link>
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm">
            <TrendingUp size={18} />
          </div>
          <div>
            <h1 className="text-base font-semibold text-gray-900 dark:text-gray-50 leading-tight">MFN Returns Forecast</h1>
            <p className="text-[11px] text-gray-400">Expected arrivals at the warehouse — {span}-day window</p>
          </div>
        </div>

        {/* Current window range (navigation arrows flank the chart below) */}
        <div className="ml-2 text-center leading-tight">
          <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">{rangeLabel || '—'}</div>
          <div className="text-[10px] text-gray-400">{windowTitle}</div>
        </div>
        {offset !== 0 && (
          <button
            onClick={() => setOffset(0)}
            disabled={loading || refreshing}
            className="text-xs px-2.5 py-1.5 rounded-lg font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 transition-colors"
          >
            Today
          </button>
        )}

        <div className="flex-1" />
        {data && (
          <span className="text-[11px] text-gray-400">
            Updated {format(parseISO(data.generatedAt), 'MMM d, h:mm a')}
            {typeof data.refreshed === 'number' && ` · tracked ${data.refreshed}${data.failed ? ` (${data.failed} failed)` : ''}`}
          </span>
        )}
        <button
          onClick={() => refresh(offset, span)}
          disabled={refreshing || loading}
          className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors shadow-sm"
          title="Pull live carrier tracking for the returns in this window, then rebuild the forecast"
        >
          <RefreshCcw size={13} className={clsx(refreshing && 'animate-spin')} />
          {refreshing ? 'Tracking…' : 'Refresh tracking'}
        </button>
      </div>

      {/* Search + zoom band */}
      <div className="flex flex-wrap items-center gap-3 px-6 py-2.5 border-b bg-gray-50/60 dark:bg-gray-900/40 dark:border-gray-800">
        <form onSubmit={(e) => { e.preventDefault(); locate() }} className="flex items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={query}
              onChange={(e) => { setQuery(e.target.value); if (locateMsg) setLocateMsg(null) }}
              placeholder="Jump to order # or tracking #"
              className="input h-8 text-sm pl-8 pr-7 w-72"
            />
            {query && (
              <button type="button" onClick={() => { setQuery(''); setLocateMsg(null); setHighlightId(null) }} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={locating || !query.trim()}
            className="inline-flex items-center gap-1.5 text-xs px-3 h-8 rounded-lg font-medium bg-gray-800 dark:bg-gray-700 text-white hover:bg-gray-900 dark:hover:bg-gray-600 disabled:opacity-40 transition-colors"
          >
            {locating ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
            Locate
          </button>
        </form>
        {locateMsg && <span className="text-xs text-amber-600 dark:text-amber-400">{locateMsg}</span>}

        <div className="flex-1" />

        {/* Zoom (see more/fewer days at once) */}
        <div className="flex items-center gap-1 rounded-lg border dark:border-gray-700 p-0.5">
          <button
            onClick={zoomIn}
            disabled={!canZoomIn || loading}
            title="Zoom in (fewer days)"
            className="p-1.5 rounded-md text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30 transition-colors"
          >
            <ZoomIn size={15} />
          </button>
          <span className="px-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200 tabular-nums min-w-[46px] text-center">{span} days</span>
          <button
            onClick={zoomOut}
            disabled={!canZoomOut || loading}
            title="Zoom out (more days)"
            className="p-1.5 rounded-md text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30 transition-colors"
          >
            <ZoomOut size={15} />
          </button>
        </div>
      </div>

      {error && (
        <div className="mx-6 mt-4 flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 text-sm">
          <AlertTriangle size={15} /> {error}
        </div>
      )}

      {/* Stat strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 px-6 pt-4">
        <StatCard icon={<Inbox size={15} />} label={offset === 0 ? 'Inbound this week' : 'Returns this window'} value={loading ? '—' : String(totalWindow)} accent="indigo" />
        <StatCard icon={<Package size={15} />} label="Est. return value" value={loading ? '—' : `$${totalValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}`} accent="violet" />
        <StatCard icon={<CalendarDays size={15} />} label="Peak day" value={loading || !peak || peak.count === 0 ? '—' : `${dayLabel(peak.date, data?.todayDate).top} · ${peak.count}`} accent="blue" />
        <StatCard icon={<AlertTriangle size={15} />} label="Overdue in transit" value={loading ? '—' : String(overdue)} accent={overdue > 0 ? 'amber' : 'gray'} />
      </div>

      {/* Chart with day-shift arrows on either side */}
      <div className="px-4 sm:px-6 pt-4">
        <div className="flex items-stretch gap-1 sm:gap-2">
          <button
            onClick={() => setOffset(o => o - 1)}
            disabled={loading || refreshing}
            title="Shift back one day"
            aria-label="Shift back one day"
            className="group shrink-0 w-9 sm:w-12 flex items-center justify-center rounded-2xl border bg-white dark:bg-gray-900 dark:border-gray-800 text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:border-indigo-300 dark:hover:border-indigo-600 hover:bg-indigo-50/50 dark:hover:bg-indigo-500/10 disabled:opacity-30 disabled:hover:bg-white dark:disabled:hover:bg-gray-900 transition-colors shadow-sm"
          >
            <ChevronLeft size={30} className="group-active:-translate-x-0.5 transition-transform" />
          </button>

          <div className="flex-1 min-w-0 rounded-2xl border bg-white dark:bg-gray-900 dark:border-gray-800 p-4 shadow-sm">
          {loading ? (
            <div className="h-[280px] flex items-center justify-center text-gray-400">
              <Loader2 className="animate-spin" size={22} />
            </div>
          ) : totalWindow === 0 ? (
            <div className="h-[280px] flex flex-col items-center justify-center text-center text-gray-400 gap-2">
              <Truck size={28} className="opacity-40" />
              <p className="text-sm font-medium text-gray-500 dark:text-gray-400">No returns {offset < 0 ? 'landed' : 'expected'} in this window ({rangeLabel})</p>
              <p className="text-xs">Use the arrows to change the window, or “Refresh tracking” for the latest carrier estimates.</p>
            </div>
          ) : (
            <svg viewBox={`0 0 ${VBW} ${VBH}`} className="w-full h-auto" style={{ maxHeight: 340 }}>
              <defs>
                <linearGradient id="fcArea" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#6366f1" stopOpacity="0.32" />
                  <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="fcLine" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#6366f1" />
                  <stop offset="100%" stopColor="#8b5cf6" />
                </linearGradient>
                <filter id="fcGlow" x="-50%" y="-50%" width="200%" height="200%">
                  <feGaussianBlur stdDeviation="6" result="b" />
                  <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
                </filter>
              </defs>

              {/* gridlines */}
              {gridLines.map((g, i) => (
                <g key={i}>
                  <line x1={PAD_L} y1={g.y} x2={VBW - PAD_R} y2={g.y} stroke="currentColor" className="text-gray-200 dark:text-gray-800" strokeWidth={1} strokeDasharray={i === gridLines.length - 1 ? '0' : '4 6'} />
                  <text x={PAD_L - 10} y={g.y + 4} textAnchor="end" className="fill-gray-400 text-[13px]">{g.val}</text>
                </g>
              ))}

              {/* selected guide */}
              {selected && (
                <line
                  x1={points[selectedIdx].x} y1={PAD_T - 8} x2={points[selectedIdx].x} y2={PAD_T + PLOT_H}
                  stroke="currentColor" className="text-indigo-300 dark:text-indigo-600/60" strokeWidth={1.5} strokeDasharray="3 4"
                />
              )}

              {/* area + line */}
              <path d={areaPath} fill="url(#fcArea)" />
              <path d={linePath} fill="none" stroke="url(#fcLine)" strokeWidth={3} strokeLinecap="round" />

              {/* points */}
              {points.map(({ x, y, d, i }) => {
                const active = i === selectedIdx
                const hovered = i === hoverIdx
                const hasOverdue = i === 0 && d.overdueCount > 0
                const lab = dayLabel(d.date, data?.todayDate)
                // Thin labels/bubbles on wide spans so they don't collide.
                const showLabel = i % labelEvery === 0 || i === days.length - 1 || active
                const showCount = d.count > 0 && (days.length <= 14 || active || hovered)
                const dense = days.length > 21
                return (
                  <g key={i} className="cursor-pointer" onClick={() => setSelectedIdx(i)} onMouseEnter={() => setHoverIdx(i)} onMouseLeave={() => setHoverIdx(null)}>
                    {/* generous hit target */}
                    <rect x={x - PLOT_W / (days.length * 2)} y={PAD_T - 20} width={PLOT_W / days.length} height={PLOT_H + 40} fill="transparent" />
                    {/* count bubble */}
                    {showCount && (
                      <text x={x} y={y - 16} textAnchor="middle" className={clsx('font-bold', active ? 'fill-indigo-600 dark:fill-indigo-300' : 'fill-gray-500 dark:fill-gray-400')} style={{ fontSize: 16 }}>
                        {d.count}
                      </text>
                    )}
                    {(active || hovered) && <circle cx={x} cy={y} r={11} fill="#8b5cf6" opacity={0.18} filter="url(#fcGlow)" />}
                    <circle
                      cx={x} cy={y} r={active ? 7.5 : hovered ? 6.5 : dense ? 3 : 5}
                      fill={hasOverdue ? '#f59e0b' : '#fff'}
                      stroke={hasOverdue ? '#f59e0b' : 'url(#fcLine)'}
                      strokeWidth={active ? 4 : dense ? 2 : 3}
                      className="dark:[&]:fill-gray-900 transition-all"
                    />
                    {/* x labels */}
                    {showLabel && (
                      <>
                        <text x={x} y={PAD_T + PLOT_H + 24} textAnchor="middle" className={clsx('font-semibold', active ? 'fill-indigo-600 dark:fill-indigo-300' : 'fill-gray-600 dark:fill-gray-300')} style={{ fontSize: days.length > 21 ? 11 : 14 }}>{lab.top}</text>
                        <text x={x} y={PAD_T + PLOT_H + 42} textAnchor="middle" className="fill-gray-400" style={{ fontSize: days.length > 21 ? 10 : 12 }}>{lab.sub}</text>
                      </>
                    )}
                  </g>
                )
              })}
            </svg>
          )}
          {!loading && totalWindow > 0 && (
            <p className="text-center text-[11px] text-gray-400 mt-1">Click any day to see the returns scheduled to arrive</p>
          )}
          </div>

          <button
            onClick={() => setOffset(o => o + 1)}
            disabled={loading || refreshing}
            title="Shift forward one day"
            aria-label="Shift forward one day"
            className="group shrink-0 w-9 sm:w-12 flex items-center justify-center rounded-2xl border bg-white dark:bg-gray-900 dark:border-gray-800 text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:border-indigo-300 dark:hover:border-indigo-600 hover:bg-indigo-50/50 dark:hover:bg-indigo-500/10 disabled:opacity-30 disabled:hover:bg-white dark:disabled:hover:bg-gray-900 transition-colors shadow-sm"
          >
            <ChevronRight size={30} className="group-active:translate-x-0.5 transition-transform" />
          </button>
        </div>
      </div>

      {/* Day detail grid */}
      {!loading && selected && (
        <div ref={detailRef} className="px-6 py-4 scroll-mt-4">
          <div className="rounded-2xl border bg-white dark:bg-gray-900 dark:border-gray-800 shadow-sm overflow-hidden">
            <div className="flex items-center gap-2 px-5 py-3 border-b dark:border-gray-800 bg-gray-50/70 dark:bg-gray-800/30">
              <CalendarDays size={16} className="text-indigo-500" />
              <h2 className="text-sm font-semibold text-gray-800 dark:text-gray-100">
                {dayLabel(selected.date, data?.todayDate).top} · {format(parseISO(selected.date), 'EEEE, MMM d')}
              </h2>
              <span className="text-xs font-medium text-gray-400">
                {selected.count} {selected.count === 1 ? 'return' : 'returns'}
                {selected.overdueCount > 0 && <span className="text-amber-500"> · {selected.overdueCount} overdue</span>}
              </span>
            </div>

            {selected.returns.length === 0 ? (
              <div className="py-12 text-center text-sm text-gray-400">No returns on this day.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wider text-gray-400 border-b dark:border-gray-800">
                      <th className="px-5 py-2.5 font-medium">Order #</th>
                      <th className="px-3 py-2.5 font-medium" title="Units received back into inventory on a return / total units on the order">Returned</th>
                      <th className="px-4 py-2.5 font-medium">Item Returned</th>
                      <th className="px-4 py-2.5 font-medium">Reason for Return</th>
                      <th className="px-4 py-2.5 font-medium">Return Tracking #</th>
                      <th className="px-5 py-2.5 font-medium">Tracking Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Process</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.returns.map((r) => {
                      const si = statusInfo(r.trackingStatus)
                      const complete = r.unitsOrdered > 0 && r.unitsReturned >= r.unitsOrdered
                      const unitCls = r.unitsReturned === 0
                        ? 'text-gray-400 bg-gray-100 dark:bg-gray-800'
                        : complete
                          ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10'
                          : 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10'
                      // In-transit day count from the first real carrier scan (label creation excluded)
                      let statusLabel = si.label
                      if (si.key === 'transit' && r.tenderedAt && data?.todayDate) {
                        const d = Math.max(0, Math.round((Date.parse(`${data.todayDate}T00:00:00Z`) - Date.parse(r.tenderedAt)) / 86_400_000))
                        statusLabel = d === 0 ? 'In transit today' : `In transit for ${d} day${d === 1 ? '' : 's'}`
                      }
                      const highlighted = r.id === highlightId
                      return (
                        <tr
                          key={r.id}
                          className={clsx(
                            'border-b last:border-0 dark:border-gray-800/60 transition-colors',
                            highlighted ? 'bg-indigo-50/70 dark:bg-indigo-500/10 ring-1 ring-inset ring-indigo-300 dark:ring-indigo-500/40' : 'hover:bg-gray-50 dark:hover:bg-gray-800/30',
                          )}
                        >
                          <td className="px-5 py-3 font-mono text-xs text-gray-700 dark:text-gray-200 whitespace-nowrap">
                            {r.orderId}
                            {r.isOverdue && (
                              <span className="ml-2 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                                <AlertTriangle size={10} /> overdue
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span
                              title={`${r.unitsReturned} of ${r.unitsOrdered} unit${r.unitsOrdered === 1 ? '' : 's'} received back into inventory on a return`}
                              className={clsx('inline-flex items-center justify-center min-w-[2.75rem] px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums', unitCls)}
                            >
                              {r.unitsReturned}/{r.unitsOrdered}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-gray-700 dark:text-gray-200 max-w-[320px]">
                            <span className="line-clamp-2">{r.item ?? <span className="text-gray-400">—</span>}</span>
                          </td>
                          <td className="px-4 py-3 text-gray-600 dark:text-gray-300 max-w-[280px] align-top">
                            <span className="line-clamp-2">{r.reason ?? <span className="text-gray-400">—</span>}</span>
                            {r.buyerComment && (
                              <p className="mt-1 text-xs italic text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded px-2 py-1 whitespace-pre-wrap line-clamp-3" title={r.buyerComment}>
                                “{r.buyerComment}”
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5">
                              {r.trackingNumber ? (
                                r.trackingUrl ? (
                                  <a href={r.trackingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-mono text-xs text-blue-600 dark:text-blue-400 hover:underline">
                                    {r.carrier && <span className="text-[10px] font-sans font-semibold text-gray-400 uppercase">{r.carrier}</span>}
                                    {r.trackingNumber}
                                    <ExternalLink size={11} />
                                  </a>
                                ) : (
                                  <span className="font-mono text-xs text-gray-500">{r.trackingNumber}</span>
                                )
                              ) : <span className="text-gray-400">—</span>}
                              {r.processed && (
                                <span title="Processed by returns staff in Process Returns" className="inline-flex items-center text-emerald-500">
                                  <CheckCircle2 size={14} />
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="px-5 py-3 whitespace-nowrap">
                            <span className={clsx('inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium', si.cls)}>
                              <span className={clsx('w-1.5 h-1.5 rounded-full', si.dot)} />
                              {statusLabel}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-right">
                            <button
                              onClick={() => setProcessRow(r)}
                              disabled={!r.trackingNumber}
                              title={r.processed ? 'Already logged in Process Returns — process again / add a unit' : 'Process this return (opens the Process Returns form prefilled with the tracking #)'}
                              className={clsx(
                                'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors disabled:opacity-40',
                                r.processed
                                  ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 hover:bg-emerald-100 dark:hover:bg-emerald-500/20'
                                  : 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10 hover:bg-indigo-100 dark:hover:bg-indigo-500/20',
                              )}
                            >
                              <PackageCheck size={13} />
                              {r.processed ? 'Processed' : 'Process'}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {processRow && (
        <ProcessReturnModal
          trackingNumber={processRow.trackingNumber ?? ''}
          carrier={processRow.carrier}
          orderId={processRow.orderId}
          onClose={() => setProcessRow(null)}
          onSaved={() => load(offset, span)}
        />
      )}
    </div>
  )
}

function StatCard({ icon, label, value, accent }: { icon: React.ReactNode; label: string; value: string; accent: 'indigo' | 'violet' | 'blue' | 'amber' | 'gray' }) {
  const accents: Record<string, string> = {
    indigo: 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10',
    violet: 'text-violet-600 dark:text-violet-400 bg-violet-50 dark:bg-violet-500/10',
    blue: 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10',
    amber: 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-500/10',
    gray: 'text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800',
  }
  return (
    <div className="rounded-xl border bg-white dark:bg-gray-900 dark:border-gray-800 px-4 py-3 shadow-sm">
      <div className="flex items-center gap-2 mb-1">
        <span className={clsx('inline-flex items-center justify-center w-6 h-6 rounded-lg', accents[accent])}>{icon}</span>
        <span className="text-[11px] font-medium text-gray-400 uppercase tracking-wide">{label}</span>
      </div>
      <div className="text-2xl font-bold text-gray-900 dark:text-gray-50 tabular-nums">{value}</div>
    </div>
  )
}
