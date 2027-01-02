'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, Loader2, Package, X } from 'lucide-react'

interface Address {
  name: string
  address1: string
  address2: string
  city: string
  state: string
  postal: string
  country: string
}

interface Warehouse {
  name: string
  line1: string
  line2: string
  city: string
  state: string
  postal: string
  country: string
}

interface Draft {
  return: { id: string; orderId: string; rmaId: string | null; sku: string | null; title: string | null }
  buyer: Address & { amazonOrderId: string }
  buyerFound: boolean
  warehouse: Warehouse
  services: { code: string; label: string }[]
  labelStatus: string
  trackingNumber: string | null
}

interface UpsAccount {
  id: string
  nickname: string
  isDefault: boolean
}

const FALLBACK_SERVICES = [
  { code: '03', label: 'UPS Ground' },
  { code: '02', label: 'UPS 2nd Day Air' },
  { code: '59', label: 'UPS 2nd Day Air A.M.' },
  { code: '13', label: 'UPS Next Day Air Saver' },
  { code: '01', label: 'UPS Next Day Air' },
  { code: '14', label: 'UPS Next Day Air Early' },
  { code: '12', label: 'UPS 3-Day Select' },
]

function positive(v: string): boolean {
  const n = Number(v)
  return Number.isFinite(n) && n > 0
}

export default function MFNNeedsLabelModal({
  returnId,
  onClose,
  onDone,
}: {
  returnId: string
  onClose: () => void
  onDone: (data: { noriDispatched?: boolean; noriError?: string | null; trackingNumber?: string }) => void
}) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [address, setAddress] = useState<Address>({
    name: '', address1: '', address2: '', city: '', state: '', postal: '', country: 'US',
  })
  const [serviceCode, setServiceCode] = useState('03')
  const [weight, setWeight] = useState('')
  const [length, setLength] = useState('')
  const [width, setWidth] = useState('')
  const [height, setHeight] = useState('')
  const [upsAccounts, setUpsAccounts] = useState<UpsAccount[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [formErr, setFormErr] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [rate, setRate] = useState<{ negotiatedRate: string | null; publishedRate: string; currency: string } | null>(null)
  const [rateErr, setRateErr] = useState<string | null>(null)
  const [rating, setRating] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/returns/needs-label/${returnId}`, { cache: 'no-store' })
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Could not load return')
        if (cancelled) return
        setDraft(data)
        setAddress({
          name: data.buyer?.name ?? '',
          address1: data.buyer?.address1 ?? '',
          address2: data.buyer?.address2 ?? '',
          city: data.buyer?.city ?? '',
          state: data.buyer?.state ?? '',
          postal: data.buyer?.postal ?? '',
          country: data.buyer?.country || 'US',
        })
      })
      .catch(err => { if (!cancelled) setLoadErr(err instanceof Error ? err.message : 'Could not load return') })
    fetch('/api/ups/credentials')
      .then(r => r.json())
      .then(data => {
        if (cancelled) return
        const accts: UpsAccount[] = data.accounts ?? []
        setUpsAccounts(accts)
        const def = accts.find(a => a.isDefault) ?? accts[0]
        if (def) setSelectedAccountId(def.id)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [returnId])

  const alreadyGenerated = Boolean(draft?.trackingNumber) || (draft?.labelStatus && draft.labelStatus !== 'needs_label')

  // Get a UPS rate quote for the current address + package, before generating.
  async function handleGetRate() {
    setFormErr(null); setRateErr(null)
    if (!address.name.trim() || !address.address1.trim() || !address.city.trim() || !address.state.trim() || !address.postal.trim()) {
      setFormErr('Buyer name, street, city, state, and ZIP are required'); return
    }
    if (!positive(weight)) { setFormErr('Weight (lb) is required and must be a positive number'); return }
    setRating(true); setRate(null)
    try {
      const res = await fetch('/api/return-label/rate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipFromName: address.name.trim(), shipFromAddress1: address.address1.trim(),
          shipFromAddress2: address.address2.trim(), shipFromCity: address.city.trim(),
          shipFromState: address.state.trim(), shipFromPostal: address.postal.trim(),
          shipFromCountry: address.country.trim() || 'US',
          serviceCode, weightValue: Number(weight), weightUnit: 'LBS',
          ...(positive(length) && positive(width) && positive(height)
            ? { length: Number(length), width: Number(width), height: Number(height), dimUnit: 'IN' } : {}),
          ...(selectedAccountId ? { upsCredentialId: selectedAccountId } : {}),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Rate quote failed')
      setRate(data)
    } catch (err) {
      setRateErr(err instanceof Error ? err.message : 'Could not fetch rate')
    } finally {
      setRating(false)
    }
  }

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault()
    setFormErr(null)
    if (!address.name.trim() || !address.address1.trim() || !address.city.trim() || !address.state.trim() || !address.postal.trim()) {
      setFormErr('Buyer name, street, city, state, and ZIP are required')
      return
    }
    if (!positive(weight)) {
      setFormErr('Weight (lb) is required and must be a positive number')
      return
    }
    if (!positive(length) || !positive(width) || !positive(height)) {
      setFormErr('Dimensions L × W × H (in) are required and must be positive numbers')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch(`/api/returns/needs-label/${returnId}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipFromName: address.name.trim(),
          shipFromAddress1: address.address1.trim(),
          shipFromAddress2: address.address2.trim(),
          shipFromCity: address.city.trim(),
          shipFromState: address.state.trim(),
          shipFromPostal: address.postal.trim(),
          shipFromCountry: address.country.trim() || 'US',
          serviceCode,
          weightValue: Number(weight),
          length: Number(length),
          width: Number(width),
          height: Number(height),
          ...(selectedAccountId ? { upsCredentialId: selectedAccountId } : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Label generation failed')
      onDone(data)
      onClose()
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : 'Label generation failed')
    } finally {
      setSubmitting(false)
    }
  }

  const inputCls = 'input !py-1.5 text-sm'
  const labelCls = 'block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1'
  const services = draft?.services?.length ? draft.services : FALLBACK_SERVICES

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={onClose}>
      <div
        className="card w-full sm:max-w-lg max-h-[92vh] overflow-auto rounded-t-xl sm:rounded-xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Generate & upload label</h2>
            <p className="text-xs text-gray-500 mt-0.5 font-mono truncate">
              {draft?.return.orderId ?? 'Loading…'}
              {draft?.return.rmaId ? ` · RMA ${draft.return.rmaId}` : ''}
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded text-gray-400 hover:text-gray-700 dark:hover:text-gray-200" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        {loadErr ? (
          <div className="m-4 text-sm text-red-700 dark:text-red-300 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" /> {loadErr}
          </div>
        ) : !draft ? (
          <div className="flex items-center justify-center gap-2 text-gray-500 py-16">
            <Loader2 className="h-5 w-5 animate-spin" /> Loading…
          </div>
        ) : alreadyGenerated ? (
          <div className="p-4 space-y-3">
            <p className="text-sm text-gray-700 dark:text-gray-300">
              A UPS return label is already generated for this return
              {draft.trackingNumber ? <> (<span className="font-mono">{draft.trackingNumber}</span>)</> : null}.
              Re-send it to Nori from the row instead of generating again.
            </p>
            <button type="button" onClick={onClose} className="btn-primary !py-1.5 !px-3 text-sm">Close</button>
          </div>
        ) : (
          <form onSubmit={handleGenerate} className="p-4 space-y-4">
            {!draft.buyerFound && (
              <div className="flex items-center gap-2 rounded-md bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                Buyer address was not found on the order — enter it below.
              </div>
            )}

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">From (buyer)</h3>
              <div className="space-y-2">
                <div>
                  <label className={labelCls}>Full name</label>
                  <input className={inputCls} value={address.name} onChange={e => setAddress(a => ({ ...a, name: e.target.value }))} required />
                </div>
                <div>
                  <label className={labelCls}>Address line 1</label>
                  <input className={inputCls} value={address.address1} onChange={e => setAddress(a => ({ ...a, address1: e.target.value }))} required />
                </div>
                <div>
                  <label className={labelCls}>Address line 2 <span className="font-normal text-gray-400">(optional)</span></label>
                  <input className={inputCls} value={address.address2} onChange={e => setAddress(a => ({ ...a, address2: e.target.value }))} />
                </div>
                <div className="grid grid-cols-5 gap-2">
                  <div className="col-span-2">
                    <label className={labelCls}>City</label>
                    <input className={inputCls} value={address.city} onChange={e => setAddress(a => ({ ...a, city: e.target.value }))} required />
                  </div>
                  <div>
                    <label className={labelCls}>State</label>
                    <input className={inputCls} value={address.state} maxLength={2} onChange={e => setAddress(a => ({ ...a, state: e.target.value }))} required />
                  </div>
                  <div>
                    <label className={labelCls}>ZIP</label>
                    <input className={inputCls} value={address.postal} onChange={e => setAddress(a => ({ ...a, postal: e.target.value }))} required />
                  </div>
                  <div>
                    <label className={labelCls}>Country</label>
                    <input className={inputCls} value={address.country} maxLength={2} onChange={e => setAddress(a => ({ ...a, country: e.target.value }))} required />
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 px-3 py-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">To (warehouse)</h3>
              <p className="text-sm text-gray-800 dark:text-gray-200">{draft.warehouse.name}</p>
              <p className="text-xs text-gray-500">
                {draft.warehouse.line1}{draft.warehouse.line2 ? `, ${draft.warehouse.line2}` : ''}<br />
                {draft.warehouse.city}, {draft.warehouse.state} {draft.warehouse.postal}
              </p>
            </div>

            <div>
              <div className="flex items-center gap-2 mb-2">
                <Package className="h-3.5 w-3.5 text-gray-500" />
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Package</h3>
              </div>
              <div className="space-y-2">
                {upsAccounts.length > 1 && (
                  <div>
                    <label className={labelCls}>UPS account</label>
                    <select className={inputCls} value={selectedAccountId} onChange={e => setSelectedAccountId(e.target.value)}>
                      {upsAccounts.map(a => (
                        <option key={a.id} value={a.id}>{a.nickname}{a.isDefault ? ' (Default)' : ''}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label className={labelCls}>UPS service</label>
                  <select className={inputCls} value={serviceCode} onChange={e => setServiceCode(e.target.value)}>
                    {services.map(s => <option key={s.code} value={s.code}>{s.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Weight (lb)</label>
                  <input className={inputCls} type="number" min="0.1" step="0.1" inputMode="decimal" placeholder="e.g. 2.5"
                    value={weight} onChange={e => setWeight(e.target.value)} required />
                </div>
                <div>
                  <label className={labelCls}>Dimensions L × W × H (in)</label>
                  <div className="grid grid-cols-3 gap-2">
                    <input className={inputCls} type="number" min="0.1" step="0.1" inputMode="decimal" placeholder="Length"
                      value={length} onChange={e => setLength(e.target.value)} required />
                    <input className={inputCls} type="number" min="0.1" step="0.1" inputMode="decimal" placeholder="Width"
                      value={width} onChange={e => setWidth(e.target.value)} required />
                    <input className={inputCls} type="number" min="0.1" step="0.1" inputMode="decimal" placeholder="Height"
                      value={height} onChange={e => setHeight(e.target.value)} required />
                  </div>
                </div>
              </div>
            </div>

            {formErr && (
              <div className="flex items-center gap-2 rounded-md bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {formErr}
              </div>
            )}

            {(rating || rateErr || rate) && (
              <div className="flex items-center gap-2 rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 px-3 py-2">
                <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Est. cost</span>
                {rating && <span className="inline-flex items-center gap-2 text-xs text-gray-500"><Loader2 className="h-3.5 w-3.5 animate-spin text-amazon-blue" /> Fetching from UPS…</span>}
                {!rating && rateErr && <span className="text-xs text-red-600">{rateErr}</span>}
                {!rating && rate && (
                  <span className="text-base font-bold text-green-600">
                    ${parseFloat(rate.negotiatedRate ?? rate.publishedRate).toFixed(2)}
                    <span className="text-[11px] font-medium text-gray-400 ml-1">{rate.currency}</span>
                    {rate.negotiatedRate && <span className="text-[11px] font-normal text-gray-400 line-through ml-2">${parseFloat(rate.publishedRate).toFixed(2)}</span>}
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} className="btn-ghost !py-1.5 !px-3 text-sm">Cancel</button>
              <button type="button" onClick={handleGetRate} disabled={rating || submitting} className="btn-ghost !py-1.5 !px-3 text-sm border border-amazon-blue text-amazon-blue disabled:opacity-60">
                {rating ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {rating ? 'Getting rate…' : 'Get Rate'}
              </button>
              <button type="submit" disabled={submitting} className="btn-primary !py-1.5 !px-3 text-sm disabled:opacity-60">
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {submitting ? 'Generating…' : 'Generate & upload'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
