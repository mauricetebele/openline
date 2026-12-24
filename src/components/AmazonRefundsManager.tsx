'use client'
import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { clsx } from 'clsx'
import { Flag, CheckCircle2, RefreshCw, Loader2, DollarSign, Undo2, Copy, Search, X } from 'lucide-react'

// Small Amazon "a" mark for the FBA-returns shortcut.
function AmazonIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M13.23 10.56c0-.94-.02-1.72-.5-2.55-.4-.68-1.05-1.1-1.75-1.1-.96 0-1.7.72-1.7 1.8 0 2.12 1.9 2.5 3.66 2.85v-1zm2.4 5.8c-.16.14-.38.15-.56.06-.8-.66-.94-.96-1.37-1.6-1.32 1.34-2.25 1.74-3.95 1.74-2.02 0-3.6-1.24-3.6-3.74 0-1.95 1.06-3.28 2.56-3.93 1.3-.57 3.13-.68 4.52-.83v-.3c0-.57.05-1.25-.3-1.74-.28-.44-.83-.62-1.32-.62-.9 0-1.7.46-1.9 1.42-.04.2-.2.42-.4.43l-2.32-.25c-.2-.05-.42-.2-.36-.5.53-2.8 3.07-3.65 5.34-3.65 1.16 0 2.68.3 3.6 1.18 1.16 1.08 1.05 2.53 1.05 4.1v3.72c0 1.12.46 1.6.9 2.2.14.2.18.45-.02.62-.5.4-1.36 1.16-1.84 1.6zM21.9 18.4c-2.72 2-6.67 3.07-10.06 3.07-4.76 0-9.04-1.76-12.28-4.68-.25-.23-.03-.54.28-.36 3.5 2.03 7.82 3.26 12.28 3.26 3.02 0 6.34-.63 9.4-1.92.46-.2.85.3.4.63zm1-.98c-.35-.44-2.3-.2-3.18-.1-.26.03-.3-.2-.06-.37 1.55-1.1 4.1-.78 4.4-.41.3.37-.08 2.94-1.54 4.16-.22.2-.44.1-.34-.16.32-.83 1.04-2.68.72-3.12z"/>
    </svg>
  )
}

interface Refund {
  id: string
  transactionId: string
  postedDate: string
  amount: number
  buyerRefundAmount: number | null
  refundReason: string | null
  refundReasonSource: string | null
  currency: string
  orderId: string | null
  transactionType: string | null
  description: string | null
  status: string
  note: string | null
  flaggedByLabel: string | null
  validatedByLabel: string | null
  validatedAt: string | null
  channel: 'FBA' | 'MFN' | null
  sellerRefundTotal: number | null
  merchReturn: { received: number; sold: number } | null
  amazonReimbursement: number | null
}
interface Counts { notReviewed: number; flagged: number; validated: number }

type Tab = 'not_reviewed' | 'flagged' | 'validated'
const TABS: { key: Tab; label: string }[] = [
  { key: 'not_reviewed', label: 'Not Yet Reviewed' },
  { key: 'flagged', label: 'Flagged' },
  { key: 'validated', label: 'Validated' },
]
// Amazon return-reason codes ("CR-DEFECTIVE", "AMZ-PG-BAD-DESC", FBA "UNWANTED_ITEM",
// our own "CustomerReturn") → readable label. Unknown codes are humanized.
const REASON_LABELS: Record<string, string> = {
  'AMZ-PG-BAD-DESC': 'Inaccurate description',
  'AMZ-PG-APP-TOO-LARGE': 'Too large',
  'AMZ-PG-APP-TOO-SMALL': 'Too small',
  SWITCHEROO: 'Wrong item returned',
  UNAUTHORIZED_PURCHASE: 'Unauthorized purchase',
  MISSED_ESTIMATED_DELIVERY: 'Arrived late',
  DAMAGED_BY_FC: 'Damaged by Amazon',
  CustomerReturn: 'Customer return',
  GeneralAdjustment: 'General adjustment',
  CouldNotShip: 'Could not ship',
}
function reasonLabel(code: string): string {
  if (REASON_LABELS[code]) return REASON_LABELS[code]
  const bare = code.replace(/^(CR|AMZ-PG)-/, '')
  if (REASON_LABELS[bare]) return REASON_LABELS[bare]
  const words = bare.replace(/[_-]+/g, ' ').toLowerCase().trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  NOT_REVIEWED: { label: 'Not Reviewed', cls: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300' },
  FLAGGED: { label: 'Flagged', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  VALIDATED: { label: 'Validated', cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' },
}

const money = (n: number, c: string) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${c && c !== 'USD' ? ` ${c}` : ''}`

export default function AmazonRefundsManager() {
  const [tab, setTab] = useState<Tab>('not_reviewed')
  const [rows, setRows] = useState<Refund[]>([])
  const [counts, setCounts] = useState<Counts>({ notReviewed: 0, flagged: 0, validated: 0 })
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({})
  const [channelFilter, setChannelFilter] = useState<'all' | 'FBA' | 'MFN'>('all')
  // Row whose Order ID was opened in a new tab — stays highlighted until the
  // user clicks away, so it's clear which row they were working on.
  const [activeRowId, setActiveRowId] = useState<string | null>(null)
  // Order # or dollar amount. A search spans all three tabs.
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])
  const searching = query !== ''
  const clearSearch = () => { setSearch(''); setQuery('') }

  const load = useCallback(async (t: Tab, q: string) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/amazon-refunds?tab=${t}${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      const j = await res.json()
      setRows(j.rows ?? [])
      setCounts(j.counts ?? { notReviewed: 0, flagged: 0, validated: 0 })
      const nd: Record<string, string> = {}
      for (const r of (j.rows ?? []) as Refund[]) nd[r.id] = r.note ?? ''
      setNoteDraft(nd)
    } catch { /* ignore */ } finally { setLoading(false) }
  }, [])

  useEffect(() => { load(tab, query) }, [load, tab, query])

  // Clear the highlight when the user clicks anywhere outside the active row.
  useEffect(() => {
    if (!activeRowId) return
    function onDown(e: MouseEvent) {
      const el = (e.target as HTMLElement).closest('[data-rowid]')
      if (!el || el.getAttribute('data-rowid') !== activeRowId) setActiveRowId(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [activeRowId])

  async function sync() {
    setSyncing(true)
    try {
      const res = await fetch('/api/amazon-refunds/sync', { method: 'POST' })
      const j = await res.json()
      if (!res.ok) throw new Error(j.error || 'Sync failed')
      toast.success(`Synced — ${j.created} new refund${j.created !== 1 ? 's' : ''} compiled`)
      load(tab, query)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Sync failed')
    } finally { setSyncing(false) }
  }

  // Backfill "Refunded to Buyer" (~4 min per click, rate-limited) + re-pull the
  // FBA returns report so FBA rows get their Refund Reason. Separate requests so
  // each gets its own server time budget.
  const [backfilling, setBackfilling] = useState(false)
  async function backfill() {
    setBackfilling(true)
    const fba = fetch('/api/amazon-refunds/backfill?part=fba', { method: 'POST' })
      .then(r => r.json())
      .then(j => {
        if (j.errors?.length) toast.error(`FBA returns re-pull: ${j.errors[0]}`)
        else toast.success(`FBA returns re-pulled (${j.upserted} rows) — FBA refund reasons updated`)
      })
      .catch(() => toast.error('FBA returns re-pull failed'))
    const buyer = fetch('/api/amazon-refunds/backfill?part=buyer', { method: 'POST' })
      .then(r => r.json())
      .then(j => {
        if (j.error) throw new Error(j.error)
        toast.success(`Refunded to Buyer: filled ${j.filled} of ${j.checked} checked · ${j.remaining} remaining${j.remaining > 0 ? ' — click Backfill again' : ''}`)
      })
      .catch(e => toast.error(e instanceof Error ? e.message : 'Buyer refund backfill failed'))
    await Promise.allSettled([fba, buyer])
    load(tab, query)
    setBackfilling(false)
  }

  async function setStatus(r: Refund, status: string) {
    setBusyId(r.id)
    try {
      const res = await fetch(`/api/amazon-refunds/${r.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (!res.ok) throw new Error()
      // Row leaves the current tab — or, in search results, stays with its new status.
      if (searching) setRows(prev => prev.map(x => x.id === r.id ? { ...x, status } : x))
      else setRows(prev => prev.filter(x => x.id !== r.id))
      setCounts(prev => {
        const c = { ...prev }
        if (r.status === 'NOT_REVIEWED') c.notReviewed--
        else if (r.status === 'FLAGGED') c.flagged--
        else if (r.status === 'VALIDATED') c.validated--
        if (status === 'NOT_REVIEWED') c.notReviewed++
        else if (status === 'FLAGGED') c.flagged++
        else if (status === 'VALIDATED') c.validated++
        return c
      })
      toast.success(status === 'FLAGGED' ? 'Flagged' : status === 'VALIDATED' ? 'Validated' : 'Reopened')
    } catch {
      toast.error('Update failed')
    } finally { setBusyId(null) }
  }

  async function saveNote(r: Refund) {
    const note = noteDraft[r.id] ?? ''
    if ((r.note ?? '') === note) return
    try {
      const res = await fetch(`/api/amazon-refunds/${r.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note }),
      })
      if (!res.ok) throw new Error()
      setRows(prev => prev.map(x => x.id === r.id ? { ...x, note: note || null } : x))
      toast.success('Note saved')
    } catch {
      toast.error('Failed to save note')
    }
  }

  const visibleRows = channelFilter === 'all' ? rows : rows.filter(r => r.channel === channelFilter)

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 border-b bg-white dark:bg-gray-900 dark:border-gray-700 shrink-0 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2"><DollarSign size={18} className="text-amazon-blue" /> Review Amazon Refunds</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">Daily compilation of Amazon refund transactions to review, flag, and validate.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={backfill} disabled={backfilling || syncing}
            title="Fill Refunded to Buyer for existing refunds (~4 min per click) and re-pull FBA returns for Refund Reason"
            className="flex items-center gap-1.5 h-9 px-4 rounded-md border border-amazon-blue text-amazon-blue text-sm font-medium hover:bg-blue-50 dark:hover:bg-blue-900/20 disabled:opacity-50">
            {backfilling ? <><Loader2 size={14} className="animate-spin" /> Backfilling… (~4 min)</> : <><Undo2 size={14} className="rotate-180" /> Backfill</>}
          </button>
          <button onClick={sync} disabled={syncing}
            className="flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
            {syncing ? <><Loader2 size={14} className="animate-spin" /> Syncing…</> : <><RefreshCw size={14} /> Sync</>}
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 px-6 border-b bg-white dark:bg-gray-900 dark:border-gray-700 shrink-0">
        {TABS.map(t => {
          const n = t.key === 'not_reviewed' ? counts.notReviewed : t.key === 'flagged' ? counts.flagged : counts.validated
          return (
            <button key={t.key} onClick={() => { setTab(t.key); clearSearch() }}
              className={clsx('px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors flex items-center gap-1.5',
                tab === t.key && !searching ? 'border-amazon-blue text-amazon-blue' : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200')}>
              {t.label}
              <span className={clsx('text-[10px] font-semibold px-1.5 py-0.5 rounded-full', tab === t.key && !searching ? 'bg-amazon-blue text-white' : 'bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300')}>{n}</span>
            </button>
          )
        })}
        {/* Search */}
        <div className="ml-auto self-center pb-1 relative">
          <Search size={13} className="absolute left-2 top-[calc(50%-2px)] -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') clearSearch() }}
            placeholder="Search Order # or $ amount…"
            title="Paste an Amazon Order # or a dollar amount (matches Net Cost to Us or Refunded to Buyer). Searches all tabs."
            className="w-60 h-7 pl-7 pr-7 text-xs border border-gray-200 dark:border-gray-600 rounded-md bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-amazon-blue"
          />
          {search && (
            <button onClick={clearSearch} title="Clear search"
              className="absolute right-2 top-[calc(50%-2px)] -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
              <X size={13} />
            </button>
          )}
        </div>
        {/* Channel filter */}
        <div className="ml-3 flex items-center gap-1.5 self-center pb-1">
          <span className="text-[10px] uppercase tracking-wider text-gray-400 mr-0.5">Channel</span>
          {(['all', 'FBA', 'MFN'] as const).map(c => (
            <button key={c} onClick={() => setChannelFilter(c)}
              className={clsx('px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors',
                channelFilter === c ? 'bg-amazon-blue text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300')}>
              {c === 'all' ? 'All' : c}
            </button>
          ))}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="py-20 text-center text-sm text-gray-400 flex items-center justify-center gap-2"><Loader2 size={16} className="animate-spin" /> Loading…</div>
        ) : visibleRows.length === 0 ? (
          <div className="py-20 text-center">
            <CheckCircle2 size={36} className="mx-auto text-green-400 mb-3" />
            <p className="text-sm font-medium text-gray-400">{searching ? `No refunds match "${query}"${channelFilter !== 'all' ? ` in ${channelFilter}` : ''}.` : channelFilter !== 'all' ? `No ${channelFilter} refunds in this tab.` : tab === 'not_reviewed' ? 'Nothing left to review.' : tab === 'flagged' ? 'No flagged refunds.' : 'No validated refunds yet.'}</p>
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-gray-800 z-10">
              <tr>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Posted</th>
                {searching && <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Status</th>}
                {(tab === 'validated' || searching) && <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Validated</th>}
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Order ID</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Channel</th>
                <th className="px-3 py-2.5 text-right font-semibold text-gray-100 whitespace-nowrap" title="What the refund cost us: refunded sales minus the commission Amazon returned. Excludes sales tax (Amazon collects/remits it).">Net Cost to Us</th>
                <th className="px-3 py-2.5 text-right font-semibold text-gray-100 whitespace-nowrap" title="What the buyer got back (product + sales tax + shipping − promos). Matches Amazon's refund notification email.">Refunded to Buyer</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap" title="Return reason from Amazon's MFN / FBA returns reports, or the reason chosen when the refund was issued from OpenLine">Refund Reason</th>
                <th className="px-3 py-2.5 text-right font-semibold text-gray-100 whitespace-nowrap" title="Total seller-initiated Amazon refunds issued on this order (MFN only)">Seller Refund</th>
                <th className="px-3 py-2.5 text-right font-semibold text-gray-100 whitespace-nowrap" title="Amazon Reimbursement — total cash Amazon reimbursed us on this FBA order">Amazon RMS</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap" title="Units received back on a return vs units sold (MFN only)">Merch Return</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Type</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Description</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap w-64">Note</th>
                <th className="px-3 py-2.5 text-right font-semibold text-gray-100 whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {visibleRows.map((r, i) => (
                <tr key={r.id} data-rowid={r.id}
                  className={clsx(activeRowId === r.id
                    ? 'bg-amber-100 dark:bg-amber-900/30 ring-2 ring-inset ring-amber-400'
                    : i % 2 === 0 ? 'bg-white dark:bg-gray-900' : 'bg-gray-50 dark:bg-gray-800/50')}>
                  <td className="px-3 py-2 text-gray-500 whitespace-nowrap">{new Date(r.postedDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                  {searching && (
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={clsx('inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold', STATUS_BADGE[r.status]?.cls)}>{STATUS_BADGE[r.status]?.label ?? r.status}</span>
                    </td>
                  )}
                  {(tab === 'validated' || searching) && (
                    <td className="px-3 py-2 text-gray-500 whitespace-nowrap">
                      {r.validatedAt ? (
                        <div className="flex flex-col leading-tight">
                          <span>{new Date(r.validatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                          {r.validatedByLabel && <span className="text-[10px] text-gray-400">{r.validatedByLabel}</span>}
                        </div>
                      ) : '—'}
                    </td>
                  )}
                  <td className="px-3 py-2 font-mono whitespace-nowrap">
                    {r.orderId ? (
                      <span className="inline-flex items-center gap-1.5">
                        <a href={`https://sellercentral.amazon.com/orders-v3/order/${r.orderId}`}
                          onClick={e => { e.preventDefault(); setActiveRowId(r.id); window.open(`https://sellercentral.amazon.com/orders-v3/order/${r.orderId}`, 'amazonSellerCentral') }}
                          className="text-amazon-blue hover:underline cursor-pointer">{r.orderId}</a>
                        <button
                          onClick={() => { navigator.clipboard.writeText(r.orderId!); toast.success('Order ID copied') }}
                          title="Copy Order ID"
                          className="text-gray-300 hover:text-gray-600 dark:hover:text-gray-200">
                          <Copy size={12} />
                        </button>
                      </span>
                    ) : <span className="text-gray-400">—</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.channel === 'FBA' ? (
                      <span className="inline-flex items-center gap-1">
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">FBA</span>
                        <a href="https://sellercentral.amazon.com/fba-return"
                          onClick={e => { e.preventDefault(); window.open('https://sellercentral.amazon.com/fba-return', 'amazonSellerCentral') }}
                          title="Open FBA Returns on Amazon Seller Central"
                          className="inline-flex items-center text-amazon-orange hover:opacity-70 align-middle"><AmazonIcon /></a>
                      </span>
                    ) : r.channel === 'MFN' ? (
                      <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300">MFN</span>
                    ) : (
                      <span className="text-gray-300 dark:text-gray-600">—</span>
                    )}
                  </td>
                  <td className={clsx('px-3 py-2 text-right font-mono font-semibold whitespace-nowrap', r.amount < 0 ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400')}>{money(r.amount, r.currency)}</td>
                  <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
                    {r.buyerRefundAmount != null
                      ? <span className="text-gray-700 dark:text-gray-200">{money(r.buyerRefundAmount, r.currency)}</span>
                      : <span className="text-gray-300 dark:text-gray-600" title="Not available from Amazon yet — fills in on the next sync">—</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.refundReason
                      ? <span className="text-gray-700 dark:text-gray-200" title={`${r.refundReason} · ${r.refundReasonSource ?? ''}`}>{reasonLabel(r.refundReason)}</span>
                      : <span className="text-gray-300 dark:text-gray-600" title="No return or refund reason found in Amazon's returns reports">—</span>}
                  </td>
                  <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
                    {r.sellerRefundTotal != null && r.sellerRefundTotal > 0
                      ? <span className="text-gray-700 dark:text-gray-200">{money(r.sellerRefundTotal, r.currency)}</span>
                      : <span className="text-gray-300 dark:text-gray-600">—</span>}
                  </td>
                  <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
                    {r.amazonReimbursement != null && r.amazonReimbursement !== 0
                      ? <span className="font-semibold text-emerald-700 dark:text-emerald-400" title="Amazon reimbursed this amount on this FBA order">{money(r.amazonReimbursement, r.currency)}</span>
                      : <span className="text-gray-300 dark:text-gray-600">—</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.merchReturn
                      ? <span className={clsx('inline-flex px-1.5 py-0.5 rounded text-[11px] font-semibold',
                          r.merchReturn.received >= r.merchReturn.sold ? 'bg-green-100 text-green-700'
                          : r.merchReturn.received > 0 ? 'bg-amber-100 text-amber-800'
                          : 'bg-gray-100 text-gray-500')}>
                          {r.merchReturn.received}/{r.merchReturn.sold} RET
                        </span>
                      : <span className="text-gray-300 dark:text-gray-600">—</span>}
                  </td>
                  <td className="px-3 py-2 text-gray-600 dark:text-gray-400 whitespace-nowrap">{r.transactionType ?? 'Refund'}</td>
                  <td className="px-3 py-2 text-gray-500 dark:text-gray-400 max-w-[240px] truncate" title={r.description ?? ''}>{r.description ?? '—'}</td>
                  <td className="px-3 py-2">
                    <input
                      value={noteDraft[r.id] ?? ''}
                      onChange={e => setNoteDraft(prev => ({ ...prev, [r.id]: e.target.value }))}
                      onBlur={() => saveNote(r)}
                      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                      placeholder="Add note…"
                      className="w-full text-xs border border-gray-200 dark:border-gray-600 rounded px-2 py-1 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-amazon-blue"
                    />
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <div className="flex items-center justify-end gap-1.5">
                      {r.status !== 'NOT_REVIEWED' && (
                        <button onClick={() => setStatus(r, 'NOT_REVIEWED')} disabled={busyId === r.id}
                          title="Reopen — move back to Not Yet Reviewed"
                          className="inline-flex items-center gap-1 h-6 px-2 rounded text-[10px] font-medium border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50">
                          <Undo2 size={11} /> Reopen
                        </button>
                      )}
                      {r.status !== 'FLAGGED' && (
                        <button onClick={() => setStatus(r, 'FLAGGED')} disabled={busyId === r.id}
                          className="inline-flex items-center gap-1 h-6 px-2 rounded text-[10px] font-semibold bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50">
                          <Flag size={11} /> Flag
                        </button>
                      )}
                      {r.status !== 'VALIDATED' && (
                        <button onClick={() => setStatus(r, 'VALIDATED')} disabled={busyId === r.id}
                          className="inline-flex items-center gap-1 h-6 px-2 rounded text-[10px] font-semibold bg-green-600 text-white hover:bg-green-700 disabled:opacity-50">
                          {busyId === r.id ? <Loader2 size={11} className="animate-spin" /> : <CheckCircle2 size={11} />} Validate
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
