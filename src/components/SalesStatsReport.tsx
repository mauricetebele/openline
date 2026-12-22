'use client'

import { clsx } from 'clsx'
import { ChevronDown, ChevronUp, Download } from 'lucide-react'
import {
  SALES_STATS_COLUMNS, useSalesStatsReport, type SortKey,
} from '@/components/useSalesStatsReport'
import SalesStatsLoadProgress from '@/components/SalesStatsLoadProgress'
import GradeBadge from '@/components/GradeBadge'

// ─── Helpers ────────────────────────────────────────────────────────────────

const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function sourceBadge(source: string) {
  switch (source) {
    case 'amazon':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-orange-50 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300">Amazon</span>
    case 'backmarket':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">BackMarket</span>
    case 'wholesale':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300">Wholesale</span>
    case 'mixed':
      return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300">Mixed</span>
    default:
      return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-600">{source}</span>
  }
}

function profitColor(val: number) {
  if (val > 0) return 'text-emerald-600 dark:text-emerald-400'
  if (val < 0) return 'text-red-600 dark:text-red-400'
  return 'text-gray-500'
}

// ─── Summary Card ───────────────────────────────────────────────────────────

function SummaryCard({ label, value, formatted, valueClass }: {
  label: string; value: number; formatted?: string; valueClass?: string
}) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-sm dark:border-gray-700 dark:bg-gray-900">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">{label}</p>
      <p className={clsx('mt-1 text-lg font-bold tabular-nums', valueClass ?? 'text-gray-900 dark:text-gray-100')}>
        {formatted ?? fmt.format(value)}
      </p>
    </div>
  )
}

const FILTER_IDLE = 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800'
const FILTER_ACTIVE = 'bg-amazon-blue text-white border-amazon-blue'
const FIELD = 'px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-amazon-blue/25 focus:border-amazon-blue'

// ─── Main Component ─────────────────────────────────────────────────────────

export default function SalesStatsReport() {
  const h = useSalesStatsReport()
  const {
    today, startDate, endDate, channel, customerId, skuInput, includeFba,
    summary, loading, progress, loadStartedAt, error, sortKey, sortDir, page, customers, customerDisabled,
    sortedRows, pagedRows, totalPages,
  } = h

  const columns = SALES_STATS_COLUMNS

  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      {/* ── Filter bar ──────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-3 px-6 py-3 border-b border-gray-200/80 dark:border-gray-700 bg-white dark:bg-gray-900 shrink-0">
        {/* Quick date buttons */}
        <div className="flex gap-1">
          {[
            { label: 'Today', days: 0 },
            { label: 'Last 7 Days', days: 7 },
            { label: 'Last 30 Days', days: 30 },
          ].map(({ label, days }) => {
            const from = new Date()
            from.setDate(from.getDate() - days)
            const isActive = startDate === from.toISOString().slice(0, 10) && endDate === today
            return (
              <button
                key={label}
                onClick={() => h.setQuickRange(days)}
                className={clsx(
                  'px-3 py-1.5 text-xs rounded-lg border font-medium transition-colors',
                  isActive ? FILTER_ACTIVE : FILTER_IDLE,
                )}
              >
                {label}
              </button>
            )
          })}
        </div>

        {/* Date range */}
        <div className="flex items-center gap-2">
          <input
            type="date"
            className={clsx(FIELD, 'w-36')}
            value={startDate}
            onChange={(e) => { h.setStartDate(e.target.value); h.setPage(1) }}
          />
          <span className="text-xs text-gray-400">to</span>
          <input
            type="date"
            className={clsx(FIELD, 'w-36')}
            value={endDate}
            onChange={(e) => { h.setEndDate(e.target.value); h.setPage(1) }}
          />
        </div>

        {/* Channel dropdown */}
        <select
          value={channel}
          onChange={(e) => { h.setChannel(e.target.value); h.setPage(1) }}
          className={FIELD}
        >
          <option value="all">All Channels</option>
          <option value="amazon">Amazon</option>
          <option value="backmarket">BackMarket</option>
          <option value="wholesale">Wholesale</option>
        </select>

        {/* Customer dropdown */}
        <select
          value={customerId}
          onChange={(e) => { h.setCustomerId(e.target.value); h.setPage(1) }}
          disabled={customerDisabled}
          className={clsx(FIELD, customerDisabled && 'opacity-40 cursor-not-allowed')}
        >
          <option value="">All Customers</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>{c.companyName}</option>
          ))}
        </select>

        {/* SKU filter */}
        <input
          type="text"
          placeholder="Filter by SKU..."
          value={skuInput}
          onChange={(e) => h.setSkuInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { h.setPage(1); h.fetchData() } }}
          className={clsx(FIELD, 'w-40 placeholder:text-gray-400')}
        />

        {/* Include FBA toggle */}
        <label className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeFba}
            onChange={(e) => { h.setIncludeFba(e.target.checked); h.setPage(1) }}
            className="rounded border-gray-300 text-amazon-blue focus:ring-amazon-blue"
          />
          Include FBA
        </label>

        <button
          onClick={() => { h.setPage(1); h.fetchData() }}
          className="px-3 py-1.5 text-xs rounded-lg bg-amazon-blue text-white font-medium hover:bg-blue-700 transition-colors"
        >
          Apply
        </button>

        <button
          onClick={h.handleReset}
          className="px-3 py-1.5 text-xs rounded-lg border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 font-medium hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
        >
          Reset
        </button>

        <button
          onClick={h.handleExport}
          className="px-3 py-1.5 text-xs rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors flex items-center gap-1.5"
        >
          <Download size={12} />
          Export CSV
        </button>

        {error && !loading && <span className="text-xs text-red-600">{error}</span>}
      </div>

      {loading && (
        <div className="px-6 py-3">
          <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-sm dark:border-gray-700 dark:bg-gray-900">
            <SalesStatsLoadProgress progress={progress} startedAt={loadStartedAt} compact />
          </div>
        </div>
      )}

      {/* ── Summary cards ───────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3 px-6 py-4 shrink-0">
        <SummaryCard label="Revenue" value={summary.revenue} />
        <SummaryCard label="Units Sold" value={summary.unitsSold} formatted={summary.unitsSold.toLocaleString()} />
        <SummaryCard label="COGS" value={summary.cogs} />
        <SummaryCard label="Commission" value={summary.commission} />
        <SummaryCard label="Shipping" value={summary.shipping} />
        <SummaryCard label="Cost Codes" value={summary.costCodes} />
        <SummaryCard
          label="Net Profit"
          value={summary.profit}
          valueClass={profitColor(summary.profit)}
        />
      </div>

      {/* ── Table ───────────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-auto border-t border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900">
        <table className="w-full text-xs dark:text-gray-200">
          <thead className="sticky top-0 bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 z-10">
            <tr>
              {columns.map(({ key, label, align }) => (
                <th
                  key={key}
                  onClick={() => h.toggleSort(key as SortKey)}
                  className={clsx(
                    'px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 whitespace-nowrap cursor-pointer select-none hover:text-gray-800 dark:hover:text-gray-200 transition-colors',
                    align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left',
                  )}
                >
                  <span className="inline-flex items-center gap-1">
                    {label}
                    {sortKey === key ? (
                      sortDir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />
                    ) : (
                      <ChevronDown size={12} className="opacity-30" />
                    )}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pagedRows.length === 0 && !loading ? (
              <tr>
                <td colSpan={11} className="px-6 py-12 text-center text-gray-400">
                  {error || 'No data found for the selected filters.'}
                </td>
              </tr>
            ) : (
              pagedRows.map((row, i) => {
                const stripeBg = i % 2 === 0
                  ? 'bg-white dark:bg-gray-900'
                  : 'bg-gray-50 dark:bg-gray-800/50'
                return (
                  <tr
                    key={row.sku}
                    className={clsx(
                      'border-b border-gray-200 dark:border-gray-700 last:border-0 transition-colors',
                      stripeBg,
                      'hover:bg-blue-50/60 dark:hover:bg-blue-900/10',
                    )}
                  >
                    <td className="px-3 py-1.5 font-mono font-medium">
                      {(() => {
                        // Rows are keyed "INTERNAL-SKU [Grade]" — split the grade
                        // out and show it as a distinct color-coded badge.
                        const m = row.sku.match(/^(.*?)\s*\[([^\]]+)\]\s*$/)
                        return m
                          ? <span className="inline-flex items-center gap-1.5">{m[1]}<GradeBadge grade={m[2]} /></span>
                          : row.sku
                      })()}
                    </td>
                    <td className="px-3 py-1.5 max-w-[220px] truncate" title={row.title}>{row.title || '—'}</td>
                    <td className="px-3 py-1.5">{sourceBadge(row.channel)}</td>
                    <td className="px-3 py-1.5 text-right font-medium">{row.unitsSold}</td>
                    <td className="px-3 py-1.5 text-right font-medium">{fmt.format(row.revenue)}</td>
                    <td className="px-3 py-1.5 text-right">{fmt.format(row.cogs)}</td>
                    <td className="px-3 py-1.5 text-right">{fmt.format(row.commission)}</td>
                    <td className="px-3 py-1.5 text-right">{fmt.format(row.shipping)}</td>
                    <td className="px-3 py-1.5 text-right">{fmt.format(row.costCodes)}</td>
                    <td className={clsx('px-3 py-1.5 text-right font-semibold', profitColor(row.profit))}>
                      {fmt.format(row.profit)}
                    </td>
                    <td className={clsx('px-3 py-1.5 text-right font-medium', profitColor(row.margin))}>
                      {row.margin.toFixed(1)}%
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {/* ── Pagination ──────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between px-6 py-3 shrink-0 text-xs">
        <span className="text-gray-500 dark:text-gray-400">
          {sortedRows.length} SKUs
          {totalPages > 1 && <> &middot; Page {page} of {totalPages}</>}
        </span>
        {totalPages > 1 && (
          <div className="flex gap-1">
            <button
              disabled={page <= 1}
              onClick={() => h.setPage((p) => p - 1)}
              className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white dark:border-gray-600 dark:bg-gray-800 disabled:opacity-40 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            >
              Previous
            </button>
            <button
              disabled={page >= totalPages}
              onClick={() => h.setPage((p) => p + 1)}
              className="px-3 py-1.5 rounded-lg border border-gray-200 bg-white dark:border-gray-600 dark:bg-gray-800 disabled:opacity-40 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            >
              Next
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
