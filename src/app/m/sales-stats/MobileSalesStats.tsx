'use client'
/**
 * Phone UI for Sales Statistics. ALL filters, fetch, sort, pagination and
 * export come from `useSalesStatsReport()` — the same hook that drives the
 * desktop /sales-stats table — so the numbers cannot drift. Presentation is
 * phone-first: summary cards, SKU cards with a metrics drill-down, and a
 * filter sheet for every desktop control.
 */
import { useState } from 'react'
import { clsx } from 'clsx'
import {
  ArrowUpDown, ChevronDown, ChevronUp, Download, SlidersHorizontal,
} from 'lucide-react'
import {
  SALES_STATS_COLUMNS, useSalesStatsReport, type SortKey, type StatsRow,
} from '@/components/useSalesStatsReport'
import SalesStatsLoadProgress from '@/components/SalesStatsLoadProgress'
import {
  Btn, Chip, ErrorNote, Field, HeaderButton, KV, MobileHeader, MSheet, Pager,
  Switch, inputCls, selectCls,
} from '@/components/mobile/MobileKit'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'

const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function profitClass(val: number) {
  if (val > 0) return 'text-emerald-600'
  if (val < 0) return 'text-red-600'
  return 'text-gray-500'
}

function ChannelBadge({ source }: { source: string }) {
  const cls =
    source === 'amazon' ? 'bg-orange-100 text-orange-700'
      : source === 'backmarket' ? 'bg-blue-100 text-blue-700'
        : source === 'wholesale' ? 'bg-purple-100 text-purple-700'
          : 'bg-gray-100 text-gray-600'
  const label =
    source === 'amazon' ? 'Amazon'
      : source === 'backmarket' ? 'BackMarket'
        : source === 'wholesale' ? 'Wholesale'
          : source === 'mixed' ? 'Mixed'
            : source
  return <span className={clsx('inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold', cls)}>{label}</span>
}

function SummaryTile({ label, value, amount }: { label: string; value: string; amount?: number }) {
  return (
    <div className="rounded-2xl bg-white border border-gray-200 px-3 py-2.5 shadow-sm">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{label}</p>
      <p className={clsx('text-[15px] font-bold mt-0.5 tabular-nums', amount != null ? profitClass(amount) : 'text-gray-900')}>{value}</p>
    </div>
  )
}

function SkuCard({ row, open, onToggle }: { row: StatsRow; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} className="w-full text-left bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden active:bg-gray-50">
      <div className="px-3.5 py-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[13px] font-semibold text-gray-900 truncate">{row.sku}</p>
            <p className="text-[12px] text-gray-500 truncate mt-0.5">{row.title || '—'}</p>
          </div>
          <ChannelBadge source={row.channel} />
        </div>
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <div>
            <p className="text-[10px] uppercase tracking-wide text-gray-400">Revenue</p>
            <p className="text-[13px] font-semibold tabular-nums">{fmt.format(row.revenue)}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-gray-400">Profit</p>
            <p className={clsx('text-[13px] font-semibold tabular-nums', profitClass(row.profit))}>{fmt.format(row.profit)}</p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wide text-gray-400">Units</p>
            <p className="text-[13px] font-semibold tabular-nums">{row.unitsSold}</p>
          </div>
        </div>
        <div className="mt-2 flex items-center justify-between text-[12px] text-gray-500">
          <span>Margin {row.margin.toFixed(1)}%</span>
          <span className="inline-flex items-center gap-0.5 font-semibold text-amazon-blue">
            {open ? 'Hide details' : 'All metrics'}
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </div>
      </div>
      {open && (
        <div className="border-t border-gray-100 px-3.5 py-2 bg-gray-50">
          <KV k="Units Sold">{row.unitsSold}</KV>
          <KV k="Revenue">{fmt.format(row.revenue)}</KV>
          <KV k="COGS">{fmt.format(row.cogs)}</KV>
          <KV k="Commission">{fmt.format(row.commission)}</KV>
          <KV k="Shipping">{fmt.format(row.shipping)}</KV>
          <KV k="Cost Codes">{fmt.format(row.costCodes)}</KV>
          <KV k="Profit"><span className={profitClass(row.profit)}>{fmt.format(row.profit)}</span></KV>
          <KV k="Margin %"><span className={profitClass(row.margin)}>{row.margin.toFixed(1)}%</span></KV>
        </div>
      )}
    </button>
  )
}

export default function MobileSalesStats() {
  const h = useSalesStatsReport()
  useRegisterMobileRefresh(h.fetchData)
  const [showFilters, setShowFilters] = useState(false)
  const [showSort, setShowSort] = useState(false)
  const [openSku, setOpenSku] = useState<string | null>(null)

  const activeFilters =
    (h.channel !== 'all' ? 1 : 0) +
    (h.customerId ? 1 : 0) +
    (h.skuInput.trim() ? 1 : 0) +
    (h.includeFba ? 1 : 0)

  const sortLabel = SALES_STATS_COLUMNS.find((c) => c.key === h.sortKey)?.label ?? h.sortKey

  function applyDates(start: string, end: string) {
    h.setStartDate(start)
    h.setEndDate(end)
    h.setPage(1)
  }

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+24px)]">
      <MobileHeader
        title="Sales Stats"
        subtitle={`${h.startDate} → ${h.endDate}`}
        right={
          <HeaderButton label="Export CSV" onClick={h.handleExport} disabled={h.loading}>
            <Download size={21} />
          </HeaderButton>
        }
      />

      <div className="px-3 pt-3 space-y-3">
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {[
            { label: 'Today', days: 0 },
            { label: 'Last 7 Days', days: 7 },
            { label: 'Last 30 Days', days: 30 },
          ].map(({ label, days }) => {
            const from = new Date()
            from.setDate(from.getDate() - days)
            const isActive = h.startDate === from.toISOString().slice(0, 10) && h.endDate === h.today
            return (
              <Chip key={label} active={isActive} onClick={() => h.setQuickRange(days)}>{label}</Chip>
            )
          })}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Field label="Start date">
            <input type="date" className={inputCls} value={h.startDate} onChange={(e) => applyDates(e.target.value, h.endDate)} />
          </Field>
          <Field label="End date">
            <input type="date" className={inputCls} value={h.endDate} onChange={(e) => applyDates(h.startDate, e.target.value)} />
          </Field>
        </div>

        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setShowFilters(true)}
            className={clsx('relative flex-1 h-11 px-3 rounded-xl border inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold',
              activeFilters ? 'border-amazon-blue text-amazon-blue bg-amazon-blue/5' : 'border-gray-300 text-gray-700 bg-white')}>
            <SlidersHorizontal size={16} /> Filter{activeFilters ? ` · ${activeFilters}` : ''}
          </button>
          <button type="button" onClick={() => setShowSort(true)}
            className="flex-1 h-11 px-3 rounded-xl border border-gray-300 bg-white text-gray-700 inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold">
            <ArrowUpDown size={16} /> {sortLabel} {h.sortDir === 'asc' ? '↑' : '↓'}
          </button>
        </div>

        {h.error && <ErrorNote msg={h.error} onClose={() => h.setError('')} />}

        {h.loading ? (
          <div className="py-10 px-1">
            <SalesStatsLoadProgress progress={h.progress} startedAt={h.loadStartedAt} />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <SummaryTile label="Revenue" value={fmt.format(h.summary.revenue)} />
              <SummaryTile label="Units Sold" value={h.summary.unitsSold.toLocaleString()} />
              <SummaryTile label="COGS" value={fmt.format(h.summary.cogs)} />
              <SummaryTile label="Commission" value={fmt.format(h.summary.commission)} />
              <SummaryTile label="Shipping" value={fmt.format(h.summary.shipping)} />
              <SummaryTile label="Cost Codes" value={fmt.format(h.summary.costCodes)} />
              <div className="col-span-2">
                <SummaryTile label="Net Profit" value={fmt.format(h.summary.profit)} amount={h.summary.profit} />
              </div>
            </div>

            {h.pagedRows.length === 0 ? (
              <p className="py-10 text-center text-sm text-gray-400">No data found for the selected filters.</p>
            ) : (
              <div className="space-y-2">
                {h.pagedRows.map((row) => (
                  <SkuCard
                    key={row.sku}
                    row={row}
                    open={openSku === row.sku}
                    onToggle={() => setOpenSku((cur) => (cur === row.sku ? null : row.sku))}
                  />
                ))}
              </div>
            )}

            <Pager
              page={h.page}
              totalPages={Math.max(1, h.totalPages)}
              onPage={h.setPage}
              rangeText={`${h.sortedRows.length} SKU${h.sortedRows.length === 1 ? '' : 's'}`}
            />
          </>
        )}
      </div>

      {showFilters && (
        <MSheet
          title="Filters"
          subtitle="Same options as the desktop Sales Statistics page"
          onClose={() => setShowFilters(false)}
          footer={
            <div className="flex gap-2">
              <Btn className="flex-1" onClick={() => { h.handleReset(); setShowFilters(false) }}>Reset</Btn>
              <Btn tone="primary" className="flex-1" onClick={() => { h.setPage(1); h.fetchData(); setShowFilters(false) }}>Apply</Btn>
            </div>
          }
        >
          <div className="p-4 space-y-4">
            <Field label="Channel">
              <select className={selectCls} value={h.channel} onChange={(e) => { h.setChannel(e.target.value); h.setPage(1) }}>
                <option value="all">All Channels</option>
                <option value="amazon">Amazon</option>
                <option value="backmarket">BackMarket</option>
                <option value="wholesale">Wholesale</option>
              </select>
            </Field>
            <Field label="Customer" hint={h.customerDisabled ? 'Customer filter applies to wholesale only.' : undefined}>
              <select
                className={selectCls}
                value={h.customerId}
                disabled={h.customerDisabled}
                onChange={(e) => { h.setCustomerId(e.target.value); h.setPage(1) }}
              >
                <option value="">All Customers</option>
                {h.customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.companyName}</option>
                ))}
              </select>
            </Field>
            <Field label="SKU">
              <input
                className={inputCls}
                type="text"
                placeholder="Filter by SKU..."
                value={h.skuInput}
                onChange={(e) => h.setSkuInput(e.target.value)}
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
              />
            </Field>
            <div className="flex items-center justify-between min-h-[44px]">
              <span className="text-sm font-semibold text-gray-700">Include FBA</span>
              <Switch
                checked={h.includeFba}
                onChange={() => { h.setIncludeFba(!h.includeFba); h.setPage(1) }}
                label="Include FBA"
              />
            </div>
          </div>
        </MSheet>
      )}

      {showSort && (
        <MSheet title="Sort" onClose={() => setShowSort(false)}>
          <div className="p-2">
            {SALES_STATS_COLUMNS.map(({ key, label }) => {
              const active = h.sortKey === key
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (active) h.toggleSort(key as SortKey)
                    else { h.setSortKey(key as SortKey); h.setSortDir('desc') }
                    setShowSort(false)
                  }}
                  className={clsx(
                    'w-full flex items-center justify-between min-h-[48px] px-3 rounded-xl text-sm',
                    active ? 'bg-amazon-blue/10 text-amazon-blue font-semibold' : 'text-gray-800 active:bg-gray-50',
                  )}
                >
                  <span>{label}</span>
                  {active && <span>{h.sortDir === 'asc' ? 'Ascending' : 'Descending'}</span>}
                </button>
              )
            })}
          </div>
        </MSheet>
      )}
    </div>
  )
}
