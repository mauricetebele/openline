'use client'

import { useEffect, useState } from 'react'
import { Search, Loader2, Crown, Star, Package, Truck, AlertCircle, ExternalLink, Info } from 'lucide-react'
import { clsx } from 'clsx'

interface Account { id: string; sellerId?: string; marketplaceName?: string | null; isActive?: boolean }

interface Offer {
  sellerId: string
  sellerName: string | null
  isMyOffer: boolean
  itemCondition: string
  subCondition: string | null
  fulfillment: string
  listingPrice: number
  shippingPrice: number
  landedPrice: number
  isPrime: boolean
  isBuyBoxWinner: boolean
  shipsFrom: string | null
  feedbackRating: number | null
  feedbackCount: number | null
  unitsLeft: number | null
}
interface ConditionResult { itemCondition: string; totalOfferCount: number | null; offers: Offer[] }
interface StockProbe { attempted: boolean; matched: number; note?: string }
interface AnalyzeResult {
  asin: string
  account: { id: string; name: string | null; marketplaceId: string }
  conditions: ConditionResult[]
  totalOffers: number
  errors: string[]
  stockProbe?: StockProbe
  fetchedAt: string
}

const money = (n: number) => `$${n.toFixed(2)}`
const subLabel = (s: string | null) => (s ? s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '—')

export default function AsinAnalyzer() {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountId, setAccountId] = useState('')
  const [asin, setAsin] = useState('')
  const [includeMore, setIncludeMore] = useState(false)
  const [probeStock, setProbeStock] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<AnalyzeResult | null>(null)
  const [noriStatus, setNoriStatus] = useState<'idle' | 'running' | 'done' | 'error'>('idle')
  const [noriMsg, setNoriMsg] = useState<string | null>(null)
  const [unitsShown, setUnitsShown] = useState(false)

  useEffect(() => {
    fetch('/api/accounts')
      .then(r => r.json())
      .then((data: Account[]) => {
        setAccounts(data)
        if (data.length > 0) setAccountId(data.find(a => a.isActive)?.id ?? data[0].id)
      })
      .catch(() => {})
  }, [])

  async function analyze() {
    const a = asin.trim()
    if (!a) return
    setLoading(true); setError(null); setResult(null)
    try {
      const conditions = includeMore ? 'New,Used,Refurbished,Collectible' : 'New,Used'
      const res = await fetch(`/api/asin-analyzer?asin=${encodeURIComponent(a)}&accountId=${accountId}&conditions=${conditions}${probeStock ? '&probeStock=1' : ''}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Lookup failed')
      setResult(json)
      setNoriStatus('idle'); setNoriMsg(null); setUnitsShown(false)
    } catch (e) { setError(e instanceof Error ? e.message : 'Lookup failed') }
    finally { setLoading(false) }
  }

  // Merge bot-reported units-left into the loaded offers, matched by seller id.
  function mergeStock(offers: { sellerId?: string | null; unitsLeft?: number | null }[]) {
    const bySeller = new Map<string, number>()
    for (const o of offers) if (o.sellerId && o.unitsLeft != null) bySeller.set(o.sellerId, o.unitsLeft)
    setResult(prev => prev && ({
      ...prev,
      conditions: prev.conditions.map(c => ({
        ...c,
        offers: c.offers.map(o => (bySeller.has(o.sellerId) ? { ...o, unitsLeft: bySeller.get(o.sellerId)! } : o)),
      })),
    }))
    setUnitsShown(true)
    return bySeller.size
  }

  function applyDone(offers: { sellerId?: string | null; unitsLeft?: number | null }[], verb: string) {
    const matched = mergeStock(offers ?? [])
    setNoriStatus('done')
    setNoriMsg(matched > 0 ? `${verb} stock for ${matched} seller${matched === 1 ? '' : 's'}.` : 'Nori ran but matched no sellers (none low on stock, or not in Amazon’s offer list).')
  }

  // Ask Nori (runs on an operator machine, residential IP, anonymous session) to
  // read competitor stock, then poll for the result. Re-clicking after a timeout
  // picks up a result Nori already posted instead of starting over.
  async function getStockViaNori() {
    const a = result?.asin
    if (!a) return
    setNoriStatus('running'); setNoriMsg('Checking Nori…')
    const getLatest = async () => (await fetch(`/api/asin-analyzer/probe?asin=${encodeURIComponent(a)}`)).json()
    try {
      // 1. Load a recently-posted result, or attach to an in-flight run.
      const latest = await getLatest()
      const req = latest?.request
      const doneRecently = req?.status === 'done' && req.updatedAt && (Date.now() - new Date(req.updatedAt).getTime() < 30 * 60_000)
      if (doneRecently) { applyDone(latest.offers, 'Loaded Nori’s'); return }

      // 2. Trigger a new probe unless one is already running.
      if (req?.status !== 'pending') {
        const start = await (await fetch('/api/asin-analyzer/probe', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ asin: a }),
        })).json()
        if (!start.ok) throw new Error(start.error ?? 'Could not start the probe')
      }
      setNoriMsg('Nori is reading stock in a fresh incognito session… this can take a few minutes.')

      // 3. Poll up to ~10 minutes.
      for (let i = 0; i < 150; i++) {
        await new Promise(r => setTimeout(r, 4_000))
        const st = await getLatest()
        const status = st?.request?.status
        if (status === 'done') { applyDone(st.offers, 'Nori read'); return }
        if (status === 'error') { setNoriStatus('error'); setNoriMsg(st.request?.error ?? 'Nori reported an error.'); return }
      }
      setNoriStatus('idle')
      setNoriMsg('Still running — click “Get live stock (Nori)” again shortly to load the result once Nori posts it.')
    } catch (e) { setNoriStatus('error'); setNoriMsg(e instanceof Error ? e.message : 'Probe failed') }
  }

  const nonEmpty = result?.conditions.filter(c => c.offers.length > 0) ?? []
  const showUnits = !!result?.stockProbe?.attempted || unitsShown

  return (
    <div className="h-full overflow-auto bg-gray-50">
      <div className="max-w-5xl mx-auto px-4 py-5">
        <div className="flex items-center gap-2 mb-1">
          <Search size={18} className="text-indigo-600" />
          <h1 className="text-lg font-bold text-gray-900">ASIN Analyzer</h1>
        </div>
        <p className="text-xs text-gray-500 mb-4">Every seller&apos;s price, condition, fulfillment, and Buy Box status for an ASIN — pulled live from Amazon.</p>

        {/* Search bar */}
        <div className="flex flex-wrap items-center gap-2 bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
          <input
            value={asin}
            onChange={e => setAsin(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') analyze() }}
            placeholder="Enter ASIN (e.g. B0CABC1234) or paste an Amazon URL"
            className="flex-1 min-w-[220px] h-9 rounded-lg border border-gray-300 px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-400"
          />
          {accounts.length > 1 && (
            <select value={accountId} onChange={e => setAccountId(e.target.value)}
              className="h-9 rounded-lg border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400">
              {accounts.map(a => <option key={a.id} value={a.id}>{a.marketplaceName ?? a.sellerId ?? a.id}</option>)}
            </select>
          )}
          <label className="flex items-center gap-1.5 text-xs text-gray-600 select-none">
            <input type="checkbox" checked={includeMore} onChange={e => setIncludeMore(e.target.checked)} />
            + Refurb / Collectible
          </label>
          <label className="flex items-center gap-1.5 text-xs text-gray-600 select-none" title="Experimental, best-effort — reads Amazon's public 'Only N left' signal using an anonymous guest session (not your account). A residential proxy is recommended; may return nothing.">
            <input type="checkbox" checked={probeStock} onChange={e => setProbeStock(e.target.checked)} />
            Probe stock
          </label>
          <button onClick={analyze} disabled={loading || !asin.trim()}
            className="h-9 px-4 rounded-lg bg-indigo-600 text-white text-sm font-semibold flex items-center gap-1.5 hover:bg-indigo-700 disabled:opacity-50">
            {loading ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
            {loading ? 'Analyzing…' : 'Analyze'}
          </button>
        </div>

        {/* Units-left caveat */}
        <div className="mt-2 flex items-start gap-1.5 text-[11px] text-gray-400">
          <Info size={12} className="shrink-0 mt-0.5" />
          Amazon&apos;s API doesn&apos;t expose competitors&apos; remaining stock, so per-seller units-left isn&apos;t available — the offer counts below are the closest signal.
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">
            <AlertCircle size={15} className="shrink-0 mt-0.5" />{error}
          </div>
        )}

        {loading && (
          <div className="mt-10 flex flex-col items-center gap-2 text-gray-500">
            <Loader2 size={22} className="animate-spin" />
            <span className="text-sm">Pulling offers from Amazon…{includeMore && ' (4 conditions — this can take ~8s)'}</span>
          </div>
        )}

        {result && !loading && (
          <div className="mt-5 space-y-5">
            <div className="flex items-center gap-2 text-sm">
              <a href={`https://www.amazon.com/dp/${result.asin}`} target="_blank" rel="noopener noreferrer"
                className="font-mono font-bold text-indigo-600 hover:underline flex items-center gap-1">{result.asin} <ExternalLink size={12} /></a>
              <span className="text-gray-400">·</span>
              <span className="text-gray-600">{result.totalOffers} offer{result.totalOffers === 1 ? '' : 's'} across {nonEmpty.length} condition{nonEmpty.length === 1 ? '' : 's'}</span>
              <button onClick={getStockViaNori} disabled={noriStatus === 'running'}
                title="Nori reads competitor units-left on an operator machine (residential IP) in a separate anonymous session — not your logged-in Amazon."
                className="ml-auto inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700 disabled:opacity-60">
                {noriStatus === 'running' ? <Loader2 size={13} className="animate-spin" /> : <Package size={13} />}
                {noriStatus === 'running' ? 'Reading stock…' : 'Get live stock (Nori)'}
              </button>
            </div>
            {noriMsg && (
              <div className={clsx('text-[11px] flex items-start gap-1.5', noriStatus === 'error' ? 'text-amber-600' : 'text-gray-500')}>
                <Info size={12} className="shrink-0 mt-0.5" />{noriMsg}
              </div>
            )}

            {result.errors.length > 0 && (
              <div className="text-[11px] text-amber-600">Some conditions failed: {result.errors.join(' · ')}</div>
            )}

            {result.stockProbe?.attempted && (
              <div className={clsx('text-[11px] flex items-start gap-1.5', result.stockProbe.matched > 0 ? 'text-gray-500' : 'text-amber-600')}>
                <Info size={12} className="shrink-0 mt-0.5" />
                {result.stockProbe.matched > 0
                  ? `Stock probe: read units-left for ${result.stockProbe.matched} offer${result.stockProbe.matched === 1 ? '' : 's'} (best-effort, public signal).`
                  : (result.stockProbe.note ?? 'Stock probe returned nothing.')}
              </div>
            )}

            {nonEmpty.length === 0 && (
              <div className="text-sm text-gray-500 py-6 text-center">No offers found for this ASIN in the selected conditions.</div>
            )}

            {nonEmpty.map(cond => {
              const lowest = cond.offers[0]
              return (
                <div key={cond.itemCondition} className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                  <div className="flex items-center gap-3 px-4 py-2.5 border-b border-gray-100 bg-gray-50">
                    <span className="text-sm font-bold text-gray-800">{cond.itemCondition}</span>
                    <span className="text-xs text-gray-500">{cond.offers.length} seller{cond.offers.length === 1 ? '' : 's'}
                      {cond.totalOfferCount != null && cond.totalOfferCount > cond.offers.length ? ` (Amazon reports ${cond.totalOfferCount} total)` : ''}</span>
                    <span className="ml-auto text-xs text-gray-500">Lowest <span className="font-bold text-gray-900">{money(lowest.landedPrice)}</span></span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="text-gray-400 border-b border-gray-100">
                        <tr className="text-left">
                          <th className="px-3 py-2 font-medium">Seller</th>
                          <th className="px-3 py-2 font-medium">Condition</th>
                          <th className="px-3 py-2 font-medium">Fulfillment</th>
                          <th className="px-3 py-2 font-medium text-right">Item</th>
                          <th className="px-3 py-2 font-medium text-right">Ship</th>
                          <th className="px-3 py-2 font-medium text-right">Landed</th>
                          {showUnits && <th className="px-3 py-2 font-medium text-right">Units left</th>}
                          <th className="px-3 py-2 font-medium text-right">Feedback</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cond.offers.map((o, i) => (
                          <tr key={i} className={clsx('border-b border-gray-50 last:border-0',
                            o.isMyOffer ? 'bg-indigo-50/60' : o.isBuyBoxWinner ? 'bg-amber-50/50' : '')}>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-1.5">
                                {o.isBuyBoxWinner && <Crown size={12} className="text-amber-500 shrink-0" />}
                                <span className={clsx('font-medium', o.isMyOffer ? 'text-indigo-700' : 'text-gray-700')}>
                                  {o.isMyOffer ? 'You' : (o.sellerName ?? o.sellerId)}
                                </span>
                                {o.isPrime && <span className="text-[9px] font-bold text-blue-600 bg-blue-50 px-1 rounded">Prime</span>}
                              </div>
                              {o.shipsFrom && <div className="text-[10px] text-gray-400">ships from {o.shipsFrom}</div>}
                            </td>
                            <td className="px-3 py-2 text-gray-600">{subLabel(o.subCondition)}</td>
                            <td className="px-3 py-2">
                              <span className={clsx('inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded',
                                o.fulfillment === 'FBA' ? 'bg-orange-50 text-orange-600' : 'bg-gray-100 text-gray-600')}>
                                {o.fulfillment === 'FBA' ? <Package size={10} /> : <Truck size={10} />}{o.fulfillment}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums text-gray-600">{money(o.listingPrice)}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-gray-500">{o.shippingPrice ? money(o.shippingPrice) : '—'}</td>
                            <td className="px-3 py-2 text-right tabular-nums font-bold text-gray-900">{money(o.landedPrice)}</td>
                            {showUnits && (
                              <td className="px-3 py-2 text-right tabular-nums">
                                {o.unitsLeft != null
                                  ? <span className={clsx('font-semibold', o.unitsLeft <= 5 ? 'text-red-600' : 'text-gray-700')}>{o.unitsLeft}</span>
                                  : <span className="text-gray-300">—</span>}
                              </td>
                            )}
                            <td className="px-3 py-2 text-right text-gray-500">
                              {o.feedbackRating != null
                                ? <span className="inline-flex items-center gap-0.5"><Star size={10} className="text-amber-400" />{o.feedbackRating}%{o.feedbackCount != null ? ` (${o.feedbackCount})` : ''}</span>
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
