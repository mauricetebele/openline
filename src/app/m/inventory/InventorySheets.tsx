'use client'
/**
 * Phone sheets for every View Stock tool. Each sheet calls the SAME hook as its
 * desktop modal in InventoryView.tsx (useSerialsModal, useMpSalesModal,
 * useSKUConvertModal, …), so lookups, validation, API calls and refresh logic
 * are shared — only the markup differs (cards instead of tables, 16px inputs,
 * 44px targets, full-height bottom sheets).
 */
import { clsx } from 'clsx'
import {
  ArrowRightLeft, CheckCircle2, ChevronDown, ChevronRight, Clock, Hash, Package, Plus, RefreshCcw, Search,
  ShoppingCart, Tag, X, AlertCircle,
} from 'lucide-react'
import GradeBadge from '@/components/GradeBadge'
import {
  useSerialsModal, useModalSerialRow, useMpSalesModal, useSKUConvertModal, useSKUConvertConfirmModal,
  useMoveInventoryModal, useMoveConfirmModal, useRegradeModal, useAddRemoveInventoryModal,
  ADD_REASONS, REMOVE_REASONS, type BulkSerial, type Serial,
} from '@/components/InventoryView'
import {
  MSheet, Btn, Field, ErrorNote, SuccessNote, WarnNote, TapCheck, Segmented, inputCls, selectCls, textareaCls,
} from '@/components/mobile/MobileKit'

const lineCount = (s: string) => s.split('\n').filter(x => x.trim()).length
const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const fmtDateTime = (d: string) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })

// ─── Shared bits ─────────────────────────────────────────────────────────────

/** Serial paste/scan box + Clear / Lookup. */
function SerialInput({ value, onChange, onClear, onLookup, loading, textareaRef, placeholder, noun = 'serial', disabled, lookupTone = 'primary' }: {
  value: string
  onChange: (v: string) => void
  onClear: () => void
  onLookup: () => void
  loading: boolean
  textareaRef?: React.RefObject<HTMLTextAreaElement>
  placeholder?: string
  noun?: string
  disabled?: boolean
  lookupTone?: 'primary' | 'dark'
}) {
  const n = lineCount(value)
  return (
    <div className="space-y-2">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder ?? 'Scan or paste serial numbers, one per line…'}
        rows={4}
        disabled={disabled}
        autoCapitalize="characters" autoCorrect="off" spellCheck={false}
        className={textareaCls}
      />
      <div className="flex items-center gap-2">
        <span className="flex-1 text-[12px] text-gray-500">{n} {noun}{n !== 1 ? 's' : ''} entered</span>
        <Btn onClick={onClear} disabled={disabled}>Clear</Btn>
        <Btn tone={lookupTone} onClick={onLookup} disabled={loading || !value.trim() || disabled} busy={loading}>
          {!loading && <Search size={16} />}{loading ? 'Looking up…' : 'Lookup'}
        </Btn>
      </div>
    </div>
  )
}

/** One looked-up serial as a tappable card. */
function SerialPick({ s, checked, onToggle, disabled, extra }: { s: BulkSerial; checked?: boolean; onToggle?: () => void; disabled?: boolean; extra?: React.ReactNode }) {
  const body = (
    <>
      {onToggle && <TapCheck checked={!!checked} onChange={onToggle} label={`Select ${s.serialNumber}`} disabled={disabled} />}
      <div className="min-w-0 flex-1">
        <p className="font-mono text-[14px] font-bold text-gray-900 break-all">{s.serialNumber}</p>
        <p className="text-[12px] text-gray-500 truncate"><span className="font-mono">{s.product.sku}</span> · {s.location.warehouse.name} / {s.location.name}</p>
      </div>
      {extra}
    </>
  )
  if (!onToggle) return <div className="flex items-center gap-3 px-3 py-2.5">{body}</div>
  return (
    <div role="button" tabIndex={0} onClick={() => !disabled && onToggle()}
      className={clsx('flex items-center gap-3 px-3 py-2.5 min-h-[56px]', disabled ? 'opacity-50' : checked ? 'bg-blue-50 active:bg-blue-100' : 'active:bg-gray-50')}>
      {body}
    </div>
  )
}

function NotFound({ items, label = 'Not found' }: { items: string[]; label?: string }) {
  if (!items.length) return null
  return <WarnNote><span className="font-semibold">{label}:</span> {items.join(', ')}</WarnNote>
}

function SelectAllRow({ all, count, total, onToggle, noun = 'unit' }: { all: boolean; count: number; total: number; onToggle: () => void; noun?: string }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2 bg-gray-50 border-b border-gray-200">
      <TapCheck checked={all} onChange={onToggle} label="Select all" />
      <span className="text-[13px] font-semibold text-gray-700 flex-1">Select all</span>
      <span className="text-[12px] text-gray-500">{count} / {total} {noun}{total !== 1 ? 's' : ''}</span>
    </div>
  )
}

function EmptyHint({ icon, text }: { icon: React.ReactNode; text: string }) {
  return <div className="py-12 text-center text-gray-300">{icon}<p className="text-sm text-gray-400 mt-2">{text}</p></div>
}

// ─── Serials (on-hand tap) ───────────────────────────────────────────────────

export function SerialsSheet(props: Parameters<typeof useSerialsModal>[0]) {
  const { product, location, onClose, serials, loading, err, setErr, copied, copySerials } = useSerialsModal(props)
  return (
    <MSheet full title={product.description} subtitle={<><span className="font-mono">{product.sku}</span> · {location.warehouse.name} / {location.name}</>} onClose={onClose}
      footer={<Btn className="w-full" onClick={onClose}>Close</Btn>}>
      {loading ? (
        <p className="py-10 text-center text-sm text-gray-400">Loading…</p>
      ) : err ? (
        <div className="p-4"><ErrorNote msg={err} onClose={() => setErr('')} /></div>
      ) : serials.length === 0 ? (
        <EmptyHint icon={<Hash size={28} className="mx-auto" />} text="No serial numbers in stock at this location" />
      ) : (
        <>
          <div className="sticky top-0 z-10 flex items-center justify-between px-4 py-2 bg-white border-b border-gray-100">
            <p className="text-[13px] text-gray-600">{serials.length} unit{serials.length !== 1 ? 's' : ''} in stock</p>
            <Btn className="!h-9" onClick={copySerials}>{copied ? <><CheckCircle2 size={15} className="text-emerald-600" /> Copied!</> : 'Copy All'}</Btn>
          </div>
          <div className="divide-y divide-gray-100">
            {serials.map((s, i) => <SerialHistoryRow key={s.id} serial={s} index={i} />)}
          </div>
        </>
      )}
    </MSheet>
  )
}

function SerialHistoryRow(props: { serial: Serial; index: number }) {
  const { serial, index, expanded, history, loading, toggle } = useModalSerialRow(props)
  return (
    <div>
      <button type="button" onClick={toggle} className="w-full flex items-center gap-3 px-4 py-2.5 min-h-[56px] text-left active:bg-gray-50">
        <span className="text-[12px] text-gray-400 w-6 text-right shrink-0">{index + 1}.</span>
        {expanded ? <ChevronDown size={16} className="text-gray-400 shrink-0" /> : <ChevronRight size={16} className="text-gray-400 shrink-0" />}
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[14px] font-semibold text-gray-900 break-all">{serial.serialNumber}</p>
          <p className="text-[12px] text-gray-500">Bin <span className="font-mono">{serial.binLocation ?? '—'}</span> · {fmtDate(serial.createdAt)}</p>
        </div>
        <span className="inline-flex items-center gap-1 text-[12px] text-gray-400 shrink-0"><Clock size={13} /> History</span>
      </button>
      {expanded && (
        <div className="bg-gray-50 border-t border-gray-100 px-4 py-3">
          {loading ? (
            <p className="text-[12px] text-gray-400">Loading history…</p>
          ) : history.length === 0 ? (
            <p className="text-[12px] text-gray-400 italic">No history recorded</p>
          ) : (
            <div className="space-y-2">
              {history.map(event => (
                <div key={event.id} className="bg-white rounded-xl border border-gray-200 px-3 py-2 text-[13px] text-gray-600 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-gray-800">{event.eventType.replace(/_/g, ' ')}</span>
                    <span className="text-[11px] text-gray-400">{fmtDateTime(event.createdAt)}</span>
                  </div>
                  {event.order && (
                    <>
                      {event.order.olmNumber && <p><span className="text-gray-400">OLM #:</span> <span className="font-semibold font-mono">OLM-{event.order.olmNumber}</span></p>}
                      <p><span className="text-gray-400">{event.order.orderSource === 'backmarket' ? 'BackMarket #:' : 'Amazon #:'}</span> <span className="font-mono break-all">{event.order.amazonOrderId}</span></p>
                      {event.order.shipToName && <p><span className="text-gray-400">Buyer:</span> {event.order.shipToName}</p>}
                    </>
                  )}
                  {event.salesOrder && (
                    <>
                      <p><span className="text-gray-400">Wholesale Order:</span> <span className="font-semibold font-mono">{event.salesOrder.orderNumber}</span></p>
                      {event.salesOrder.customer && <p><span className="text-gray-400">Customer:</span> {event.salesOrder.customer.companyName}</p>}
                      {event.salesOrder.shipTracking && <p><span className="text-gray-400">Tracking:</span> <span className="font-mono break-all">{event.salesOrder.shipCarrier ? `${event.salesOrder.shipCarrier} · ` : ''}{event.salesOrder.shipTracking}</span></p>}
                    </>
                  )}
                  {event.location && <p><span className="text-gray-400">Location:</span> {event.location.warehouse.name} / {event.location.name}</p>}
                  {event.fromLocation && <p><span className="text-gray-400">From:</span> {event.fromLocation.warehouse.name} / {event.fromLocation.name}</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── MP sales detail ─────────────────────────────────────────────────────────

export function MpSalesSheet(props: Parameters<typeof useMpSalesModal>[0]) {
  const { product, gradeLabel, onClose, rangeKey, setRangeKey, from, setFrom, to, setTo, units, orders, loading, err, mpLabel } = useMpSalesModal(props)
  const ranges = [['3', 'Last 3 days'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['custom', 'Custom']] as const
  return (
    <MSheet full icon={<ShoppingCart size={18} className="text-amazon-blue shrink-0" />} title={`Marketplace Sales — ${product.sku}`} subtitle={`${product.description} · Grade ${gradeLabel}`} onClose={onClose}>
      <div className="sticky top-0 z-10 bg-gray-50 border-b border-gray-200 px-4 py-3 space-y-2.5">
        <div className="grid grid-cols-4 gap-1.5">
          {ranges.map(([k, l]) => (
            <button key={k} type="button" onClick={() => setRangeKey(k)}
              className={clsx('h-10 rounded-xl text-[12px] font-semibold', rangeKey === k ? 'bg-amazon-blue text-white' : 'bg-white border border-gray-300 text-gray-600')}>{l}</button>
          ))}
        </div>
        {rangeKey === 'custom' && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="From"><input type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} className={inputCls} /></Field>
            <Field label="To"><input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} className={inputCls} /></Field>
          </div>
        )}
        <p className="text-[13px] text-gray-600">Units sold: <span className="font-bold text-gray-900 tabular-nums">{units}</span></p>
      </div>
      <div className="px-4 py-3">
        {err ? (
          <ErrorNote msg={err} />
        ) : loading ? (
          <p className="py-10 text-center text-sm text-gray-400">Loading…</p>
        ) : orders.length === 0 ? (
          <p className="py-10 text-center text-sm text-gray-400">No marketplace sales in this range.</p>
        ) : (
          <div className="rounded-xl border border-gray-200 divide-y divide-gray-100 bg-white">
            {orders.map((o, i) => (
              <div key={`${o.orderId}-${i}`} className="px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[13px] font-semibold text-gray-800 break-all">{o.orderId}</span>
                  <span className="text-[12px] text-gray-500 shrink-0">{new Date(o.date).toLocaleDateString()}</span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[13px] text-gray-600 mt-0.5">
                  <span>{mpLabel(o.marketplace)}</span>
                  <span className="tabular-nums">
                    {o.price != null ? `$${o.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'} × {o.qty}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </MSheet>
  )
}

// ─── Convert SKU ─────────────────────────────────────────────────────────────

export function ConvertSheet(props: Parameters<typeof useSKUConvertModal>[0]) {
  const c = useSKUConvertModal(props)
  return (
    <MSheet full icon={<Tag size={18} className="text-amazon-blue shrink-0" />} title="Convert SKU" subtitle="Reassign serial numbers to a different SKU" onClose={c.onClose}
      footer={<div className="flex items-center gap-2">
        <span className="flex-1 text-[12px] text-gray-500">{c.someSelected ? `${c.selected.size} unit${c.selected.size !== 1 ? 's' : ''} selected` : 'No units selected'}</span>
        <Btn tone="primary" onClick={() => c.setShowConfirm(true)} disabled={!c.someSelected}><Tag size={16} /> Convert {c.someSelected ? c.selected.size : ''} Unit{c.selected.size !== 1 ? 's' : ''}</Btn>
      </div>}>
      <div className="p-4 space-y-3">
        <SerialInput
          value={c.input}
          onChange={v => { c.setInput(v); c.setSuccessMsg('') }}
          onClear={() => { c.setInput(''); c.setResults(null); c.setSelected(new Set()); c.setErr(''); c.setSuccessMsg('') }}
          onLookup={c.handleLookup}
          loading={c.loading}
          textareaRef={c.textareaRef}
          noun="line"
        />
        {c.err && <ErrorNote msg={c.err} onClose={() => c.setErr('')} />}
        {c.successMsg && <SuccessNote msg={c.successMsg} onClose={() => c.setSuccessMsg('')} />}
        {!c.results && !c.err && !c.loading && <EmptyHint icon={<Tag size={30} className="mx-auto" />} text="Enter serial numbers above and tap Lookup" />}
        {c.results && (
          <>
            <NotFound items={c.results.notFound} />
            {c.results.found.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-8">No serialized inventory found for the entered serial numbers.</p>
            ) : (
              <div className="rounded-xl border border-gray-200 overflow-hidden bg-white">
                <SelectAllRow all={c.allSelected} count={c.selected.size} total={c.eligible.length} onToggle={c.toggleAll} noun="in-stock unit" />
                <div className="divide-y divide-gray-100">
                  {c.results.found.map(s => {
                    const oos = s.status !== 'IN_STOCK'
                    return (
                      <SerialPick key={s.id} s={s} checked={c.selected.has(s.id)} onToggle={() => c.toggleOne(s.id)} disabled={oos}
                        extra={<span className={clsx('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold', oos ? 'bg-gray-100 text-gray-500' : 'bg-green-100 text-green-700')}>{oos ? 'Out of Stock' : 'In Stock'}</span>} />
                    )
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {c.showConfirm && <ConvertConfirmSheet count={c.selected.size} onConvert={c.handleConvert} onClose={() => c.setShowConfirm(false)} />}
    </MSheet>
  )
}

function ConvertConfirmSheet(props: Parameters<typeof useSKUConvertConfirmModal>[0]) {
  const c = useSKUConvertConfirmModal(props)
  return (
    <MSheet z={60} title={`Convert ${c.count} unit${c.count !== 1 ? 's' : ''} to?`} onClose={c.onClose}
      footer={<div className="flex gap-2">
        <Btn className="flex-1" onClick={c.onClose}>Cancel</Btn>
        <Btn tone="primary" className="flex-[2]" onClick={c.handleConfirm} disabled={!c.toProductId || c.converting} busy={c.converting}>{!c.converting && <Tag size={16} />}{c.converting ? 'Converting…' : 'Confirm Convert'}</Btn>
      </div>}>
      <div className="p-4 space-y-3">
        {c.err && <ErrorNote msg={c.err} onClose={() => c.setErr('')} />}
        <div ref={c.skuRef}>
          <Field label="Target SKU / Product">
            {c.toProductId ? (
              <div className="flex items-center gap-2 min-h-[44px] pl-3 pr-1 rounded-xl border-2 border-green-400 bg-green-50">
                <span className="flex-1 text-sm text-gray-900 break-words py-1.5">{c.selectedLabel}</span>
                <button type="button" onClick={() => { c.setToProductId(''); c.setSelectedLabel('') }} aria-label="Clear" className="w-10 h-10 flex items-center justify-center text-gray-400"><X size={18} /></button>
              </div>
            ) : (
              <div className="relative">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                <input value={c.skuSearch} onChange={e => c.setSkuSearch(e.target.value)} onFocus={() => { if (c.skuResults.length) c.setSkuOpen(true) }}
                  placeholder="Search SKU or description…" autoCapitalize="off" autoCorrect="off" className={inputCls + ' pl-9'} />
              </div>
            )}
          </Field>
          {c.skuOpen && c.skuResults.length > 0 && !c.toProductId && (
            <div className="mt-1.5 rounded-xl border border-gray-200 bg-white divide-y divide-gray-100 max-h-64 overflow-y-auto">
              {c.skuResults.map(p => (
                <button key={p.id} type="button" onClick={() => c.selectProduct(p)} className="w-full text-left px-3 py-2.5 min-h-[48px] active:bg-gray-50">
                  <p className="font-mono text-[13px] font-semibold text-orange-600">{p.sku}</p>
                  <p className="text-[12px] text-gray-600">{p.description}</p>
                </button>
              ))}
            </div>
          )}
        </div>
        {c.toProductId && (
          <WarnNote>This will reassign {c.count} serial number{c.count !== 1 ? 's' : ''} to the selected SKU and adjust inventory counts accordingly.</WarnNote>
        )}
      </div>
    </MSheet>
  )
}

// ─── Move inventory ──────────────────────────────────────────────────────────

export function MoveSheet(props: Parameters<typeof useMoveInventoryModal>[0]) {
  const m = useMoveInventoryModal(props)
  return (
    <MSheet full icon={<ArrowRightLeft size={18} className="text-amazon-blue shrink-0" />} title="Move Inventory" subtitle="Scan or paste serial numbers" onClose={m.onClose}
      footer={<div className="flex items-center gap-2">
        <span className="flex-1 text-[12px] text-gray-500">{m.someSelected ? `${m.selected.size} unit${m.selected.size !== 1 ? 's' : ''} selected` : 'No units selected'}</span>
        <Btn tone="primary" onClick={() => m.setShowConfirm(true)} disabled={!m.someSelected}><ArrowRightLeft size={16} /> Move {m.someSelected ? m.selected.size : ''} Unit{m.selected.size !== 1 ? 's' : ''}</Btn>
      </div>}>
      <div className="p-4 space-y-3">
        <SerialInput
          value={m.input}
          onChange={v => { m.setInput(v); m.setSuccessMsg('') }}
          onClear={() => { m.setInput(''); m.setResults(null); m.setSelected(new Set()); m.setErr(''); m.setSuccessMsg('') }}
          onLookup={m.handleLookup}
          loading={m.loading}
          textareaRef={m.textareaRef}
        />
        {m.err && <ErrorNote msg={m.err} onClose={() => m.setErr('')} />}
        {m.successMsg && <SuccessNote msg={m.successMsg} onClose={() => m.setSuccessMsg('')} />}
        {!m.results && !m.err && !m.loading && <EmptyHint icon={<ArrowRightLeft size={30} className="mx-auto" />} text="Enter serial numbers above and tap Lookup" />}
        {m.results && (
          <>
            <NotFound items={m.results.notFound} />
            {m.results.found.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-8">No serialized inventory found for the entered serial numbers.</p>
            ) : (
              <div className="rounded-xl border border-gray-200 overflow-hidden bg-white">
                <SelectAllRow all={m.allSelected} count={m.selected.size} total={m.results.found.length} onToggle={m.toggleAll} />
                <div className="divide-y divide-gray-100">
                  {m.results.found.map(s => <SerialPick key={s.id} s={s} checked={m.selected.has(s.id)} onToggle={() => m.toggleOne(s.id)} />)}
                </div>
              </div>
            )}
          </>
        )}
      </div>
      {m.showConfirm && <MoveConfirmSheet count={m.selected.size} onMove={m.handleMove} onClose={() => m.setShowConfirm(false)} />}
    </MSheet>
  )
}

function MoveConfirmSheet(props: Parameters<typeof useMoveConfirmModal>[0]) {
  const m = useMoveConfirmModal(props)
  return (
    <MSheet z={60} title={`Move ${m.count} unit${m.count !== 1 ? 's' : ''} to?`} onClose={m.onClose}
      footer={<div className="flex gap-2">
        <Btn className="flex-1" onClick={m.onClose}>Cancel</Btn>
        <Btn tone="primary" className="flex-[2]" onClick={m.handleConfirm} disabled={!m.locationId || m.moving} busy={m.moving}>{!m.moving && <ArrowRightLeft size={16} />}{m.moving ? 'Moving…' : 'Confirm Move'}</Btn>
      </div>}>
      <div className="p-4 space-y-3">
        {m.err && <ErrorNote msg={m.err} onClose={() => m.setErr('')} />}
        <Field label="Warehouse">
          <select value={m.warehouseId} onChange={e => { m.setWarehouseId(e.target.value); m.setLocationId('') }} className={selectCls}>
            <option value="">Select warehouse…</option>
            {m.warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </Field>
        <Field label="Location">
          <select value={m.locationId} onChange={e => m.setLocationId(e.target.value)} disabled={!m.warehouseId} className={selectCls}>
            <option value="">Select location…</option>
            {m.locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
      </div>
    </MSheet>
  )
}

// ─── Regrade ─────────────────────────────────────────────────────────────────

export function RegradeSheet(props: Parameters<typeof useRegradeModal>[0]) {
  const r = useRegradeModal(props)
  const footer = r.mode === 'serial' ? (
    <div className="flex items-center gap-2">
      <span className="flex-1 text-[12px] text-gray-500">{r.someSelected ? `${r.selected.size} unit${r.selected.size !== 1 ? 's' : ''} selected` : 'No units selected'}</span>
      <Btn tone="indigo" onClick={r.handleRegradeSerials} disabled={!r.canRegradeSerial} busy={r.submitting}>
        {!r.submitting && <Tag size={16} />}{r.submitting ? 'Regrading…' : `Regrade ${r.someSelected ? r.selected.size : ''} Unit${r.selected.size !== 1 ? 's' : ''}`}
      </Btn>
    </div>
  ) : (
    <div className="flex gap-2">
      <Btn className="flex-1" onClick={r.onClose}>Close</Btn>
      <Btn tone="indigo" className="flex-[2]" onClick={r.handleRegradeItem} disabled={!r.canSubmitItem} busy={r.submitting}>{!r.submitting && <Tag size={16} />}{r.submitting ? 'Regrading…' : 'Regrade'}</Btn>
    </div>
  )
  return (
    <MSheet full icon={<Tag size={18} className="text-indigo-600 shrink-0" />} title="Regrade Inventory" onClose={r.onClose} footer={footer}>
      <div className="px-4 pt-3">
        <Segmented value={r.mode} onChange={m => { r.setMode(m); r.setErr(''); r.setSuccessMsg('') }}
          options={[{ key: 'serial', label: 'Serialized units' }, { key: 'item', label: 'Non-serialized (qty)' }]} />
      </div>
      <div className="p-4 space-y-3">
        {r.err && <ErrorNote msg={r.err} onClose={() => r.setErr('')} />}
        {r.successMsg && <SuccessNote msg={r.successMsg} onClose={() => r.setSuccessMsg('')} />}
        {r.mode === 'serial' ? (
          <>
            <SerialInput
              value={r.input}
              onChange={v => { r.setInput(v); r.setSuccessMsg('') }}
              onClear={() => { r.setInput(''); r.setResults(null); r.setSelected(new Set()); r.setErr(''); r.setSuccessMsg('') }}
              onLookup={r.handleLookup}
              loading={r.loadingLookup}
              textareaRef={r.textareaRef}
            />
            {!r.results && !r.err && !r.loadingLookup && <EmptyHint icon={<Tag size={30} className="mx-auto" />} text="Enter serial numbers above and tap Lookup" />}
            {r.results && (
              <>
                <NotFound items={r.results.notFound} />
                {r.results.found.length === 0 ? (
                  <p className="text-sm text-gray-400 text-center py-8">No serialized inventory found for the entered serial numbers.</p>
                ) : (
                  <div className="rounded-xl border border-gray-200 overflow-hidden bg-white">
                    <SelectAllRow all={r.allSelected} count={r.selected.size} total={r.results.found.length} onToggle={r.toggleAll} />
                    <div className="divide-y divide-gray-100">
                      {r.results.found.map(s => (
                        <SerialPick key={s.id} s={s} checked={r.selected.has(s.id)} onToggle={() => r.toggleOne(s.id)}
                          extra={s.grade ? <GradeBadge grade={s.grade.grade} size="sm" /> : <span className="text-[12px] text-gray-400">—</span>} />
                      ))}
                    </div>
                  </div>
                )}
                {r.results.found.length > 0 && r.gradeOptions.length > 0 && (
                  <Field label="Regrade selected to">
                    <select value={r.toGradeId} onChange={e => r.setToGradeId(e.target.value)} className={selectCls}>
                      <option value="">Select grade…</option>
                      <option value="__REMOVE__">Remove Grade</option>
                      {r.gradeOptions.map(g => <option key={g.id} value={g.id}>{g.grade}{g.description ? ` — ${g.description}` : ''}</option>)}
                    </select>
                  </Field>
                )}
                {r.results.found.length > 0 && r.gradeOptions.length === 0 && (
                  <p className="text-[13px] text-amber-600">No grades configured for this product. Add grades in the Products section first.</p>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <Field label="SKU" required>
              <div className="relative" ref={r.dropdownRef}>
                <input value={r.sku} onChange={e => r.handleItemSkuChange(e.target.value)} onFocus={() => r.suggestions.length > 0 && r.setShowDropdown(true)}
                  placeholder="Type to search SKU…" autoCapitalize="off" autoCorrect="off" className={inputCls} />
                {r.skuLoading && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-gray-400">Searching…</span>}
                {r.showDropdown && r.suggestions.length > 0 && (
                  <div className="mt-1.5 rounded-xl border border-gray-200 bg-white divide-y divide-gray-100 max-h-60 overflow-y-auto">
                    {r.suggestions.map(p => (
                      <button key={p.id} type="button" onClick={() => r.selectItemProduct(p)} className="w-full text-left px-3 py-2.5 min-h-[48px] active:bg-gray-50">
                        <p className="font-mono text-[13px] font-semibold text-gray-700">{p.sku}</p>
                        <p className="text-[12px] text-gray-500">{p.description}</p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </Field>
            {r.skuErr && <p className="-mt-1 text-[12px] text-red-600">{r.skuErr}</p>}
            <div className="grid grid-cols-2 gap-2">
              <Field label="Warehouse" required>
                <select value={r.warehouseId} onChange={e => r.setWarehouseId(e.target.value)} className={selectCls}>
                  <option value="">Select…</option>
                  {r.warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </Field>
              <Field label="Location" required>
                <select value={r.locationId} onChange={e => r.setLocationId(e.target.value)} disabled={!r.warehouseId} className={selectCls}>
                  <option value="">Select…</option>
                  {r.filteredLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </Field>
            </div>
            {r.itemGrades.length > 0 ? (
              <>
                <Field label="From grade" required>
                  <select value={r.fromGradeId} onChange={e => r.setFromGradeId(e.target.value)} className={selectCls}>
                    <option value="">Select…</option>
                    {r.itemGrades.map(g => <option key={g.id} value={g.id}>{g.grade}{g.description ? ` — ${g.description}` : ''}</option>)}
                  </select>
                </Field>
                <Field label="To grade" required>
                  <select value={r.toItemGradeId} onChange={e => r.setToItemGradeId(e.target.value)} className={selectCls}>
                    <option value="">Select…</option>
                    <option value="__REMOVE__">Remove Grade</option>
                    {r.itemGrades.filter(g => g.id !== r.fromGradeId).map(g => <option key={g.id} value={g.id}>{g.grade}{g.description ? ` — ${g.description}` : ''}</option>)}
                  </select>
                </Field>
                <Field label="Quantity" required>
                  <input type="number" inputMode="numeric" min={1} value={r.qtyStr} onChange={e => r.setQtyStr(e.target.value)} className={inputCls + ' !w-28'} />
                </Field>
              </>
            ) : r.itemProduct ? (
              <p className="text-[13px] text-amber-600">This product has no grades configured. Add grades in the Products section first.</p>
            ) : null}
          </>
        )}
      </div>
    </MSheet>
  )
}

// ─── Add / Remove inventory ──────────────────────────────────────────────────

export function AddRemoveSheet(props: Parameters<typeof useAddRemoveInventoryModal>[0]) {
  const a = useAddRemoveInventoryModal(props)
  const removeN = a.removeResults?.found.length ?? 0
  const footer = a.mode === 'add' ? (
    <div className="space-y-2">
      {a.addErr && <ErrorNote msg={a.addErr} />}
      <div className="flex gap-2">
        <Btn className="flex-1" onClick={a.onClose}>Cancel</Btn>
        <Btn tone="primary" className="flex-[2]" onClick={a.handleAdd} disabled={!a.canAdd} busy={a.addSubmitting}>
          {!a.addSubmitting && <Plus size={16} />}{a.addSubmitting ? 'Adding…' : 'Add Inventory'}
        </Btn>
      </div>
    </div>
  ) : (
    <div className="space-y-2">
      <p className="text-[12px] text-center">{removeN ? <span className="text-red-600 font-semibold">{removeN} unit{removeN !== 1 ? 's' : ''} will be removed</span> : <span className="text-gray-400">No units to remove</span>}</p>
      <div className="flex gap-2">
        <Btn className="flex-1" onClick={a.onClose}>Cancel</Btn>
        <Btn tone="danger" className="flex-[2]" onClick={a.handleRemove} busy={a.removeSubmitting}
          disabled={!removeN || a.removeSubmitting || (a.removeReason === 'Manual FBA' && !a.fbaReference.trim())}>
          {a.removeSubmitting ? 'Removing…' : `Remove ${removeN || ''} Unit${removeN !== 1 ? 's' : ''}`}
        </Btn>
      </div>
    </div>
  )
  return (
    <MSheet full icon={<Package size={18} className="text-amazon-blue shrink-0" />} title="Add / Remove Inventory" onClose={a.onClose} footer={footer}>
      <div className="px-4 pt-3 space-y-3">
        <div className="flex bg-gray-200/70 rounded-xl p-1 gap-1">
          {(['add', 'remove'] as const).map(m => (
            <button key={m} type="button" onClick={() => a.setMode(m)}
              className={clsx('flex-1 h-9 rounded-lg text-[13px] font-semibold', a.mode === m ? (m === 'add' ? 'bg-white text-amazon-blue shadow-sm' : 'bg-white text-red-600 shadow-sm') : 'text-gray-500')}>
              {m === 'add' ? 'Add Inventory' : 'Remove Inventory'}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Warehouse" required>
            <select value={a.warehouseId} onChange={e => a.setWarehouseId(e.target.value)} className={selectCls}>
              <option value="">— Select —</option>
              {a.warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </Field>
          <Field label="Location" required>
            <select value={a.locationId} onChange={e => a.setLocationId(e.target.value)} disabled={!a.warehouseId} className={selectCls}>
              <option value="">— Select —</option>
              {a.filteredLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
        </div>
      </div>

      {a.mode === 'add' ? (
        <div className="p-4 space-y-3">
          <Field label="SKU" required>
            <div className="relative" ref={a.dropdownRef}>
              <input value={a.sku} onChange={e => a.handleSkuChange(e.target.value)} onFocus={() => a.suggestions.length > 0 && a.setShowDropdown(true)}
                placeholder="Type to search SKU…" autoComplete="off" autoCapitalize="off" autoCorrect="off" className={inputCls + ' pr-9'} />
              {a.skuLoading && <RefreshCcw size={15} className="absolute right-3 top-3.5 animate-spin text-gray-400" />}
              {a.showDropdown && a.suggestions.length > 0 && (
                <div className="mt-1.5 rounded-xl border border-gray-200 bg-white divide-y divide-gray-100 max-h-60 overflow-y-auto">
                  {a.suggestions.map(p => (
                    <button key={p.id} type="button" onClick={() => a.selectProduct(p)} className="w-full flex items-center gap-2 px-3 py-2.5 min-h-[48px] text-left active:bg-blue-50">
                      <div className="min-w-0 flex-1">
                        <p className="font-mono text-[13px] font-semibold text-gray-800 truncate">{p.sku}</p>
                        <p className="text-[12px] text-gray-500 truncate">{p.description}</p>
                      </div>
                      <span className={clsx('shrink-0 text-[11px] px-2 py-0.5 rounded-full font-medium', p.isSerializable ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-500')}>{p.isSerializable ? 'Serial' : 'Non-serial'}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Field>
          {a.skuErr && !a.showDropdown && <p className="-mt-1 text-[12px] text-red-600">{a.skuErr}</p>}
          {a.product && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-green-50 border border-green-200">
              <span className="text-[13px] text-green-700 flex-1 font-medium">{a.product.description}</span>
              <span className={clsx('text-[11px] px-2 py-0.5 rounded-full font-medium', a.product.isSerializable ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-500')}>{a.product.isSerializable ? 'Serialized' : 'Non-serial'}</span>
            </div>
          )}
          {a.grades.length > 0 && (
            <Field label="Grade">
              <select value={a.gradeId ?? ''} onChange={e => a.setGradeId(e.target.value || null)} className={selectCls}>
                <option value="">— Select grade —</option>
                {a.grades.map(g => <option key={g.id} value={g.id}>{g.grade}{g.description ? ` — ${g.description}` : ''}</option>)}
              </select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Quantity" required>
              <input type="text" inputMode="numeric" value={a.qtyStr}
                onChange={e => { if (/^\d*$/.test(e.target.value)) a.setQtyStr(e.target.value) }}
                onBlur={() => { if (!a.qtyStr || parseInt(a.qtyStr) < 1) a.setQtyStr('1') }}
                className={inputCls + ' text-center'} />
            </Field>
            <Field label="Reason" required>
              <select value={a.addReason} onChange={e => a.setAddReason(e.target.value)} className={selectCls}>
                {ADD_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Vendor">
              <select value={a.vendorId} onChange={e => a.setVendorId(e.target.value)} className={selectCls}>
                <option value="">— None —</option>
                {a.vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </Field>
            <Field label="Unit cost ($)">
              <input type="text" inputMode="decimal" value={a.costStr} onChange={e => { if (/^\d*\.?\d*$/.test(e.target.value)) a.setCostStr(e.target.value) }}
                placeholder="0.00" className={inputCls + ' text-right'} />
            </Field>
          </div>

          {a.product?.isSerializable && a.qty >= 1 && (
            <div className="space-y-2 rounded-xl border border-gray-200 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-gray-700 flex items-center gap-1"><Hash size={14} /> Serial numbers <span className="text-red-500">*</span></span>
                <span className={clsx('text-[12px] font-semibold tabular-nums', a.serialsFilled ? 'text-green-600' : 'text-gray-400')}>{a.serials.filter(s => s.trim()).length} / {a.qty} entered</span>
              </div>
              <textarea value={a.bulkText} onChange={e => a.handleBulkChange(e.target.value)} rows={3}
                placeholder={`Paste ${a.qty} serial${a.qty !== 1 ? 's' : ''} here, one per line…`} autoCapitalize="characters" autoCorrect="off" spellCheck={false} className={textareaCls} />
              <div className="flex items-center gap-2">
                <p className={clsx('flex-1 text-[12px]', a.bulkErr ? 'text-amber-600' : a.bulkReady ? 'text-green-600' : 'text-gray-400')}>
                  {a.bulkErr || (a.bulkReady ? `${a.qty} serial${a.qty !== 1 ? 's' : ''} ready` : a.bulkText ? `${a.bulkLines.length} / ${a.qty} serials` : '')}
                </p>
                <Btn tone="primary" className="!h-10" onClick={a.confirmBulkPaste} disabled={!a.bulkReady}>Confirm paste</Btn>
              </div>
              <div className="space-y-1.5">
                {a.serials.map((sn, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="text-[12px] text-gray-400 w-6 text-right shrink-0 tabular-nums">{i + 1}</span>
                    <input ref={el => { a.serialRefs.current[i] = el }} value={sn}
                      onChange={e => a.setSerials(prev => prev.map((v, j) => j === i ? e.target.value : v))}
                      onKeyDown={e => a.handleSerialKeyDown(e, i)}
                      placeholder={`Serial ${i + 1}`} enterKeyHint="next" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                      className={clsx(inputCls, 'font-mono', sn.trim() && '!border-green-300 !bg-green-50')} />
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-gray-400">Tip: scan barcodes directly — Enter auto-advances to the next field.</p>
              {a.serialsValidating && <div className="flex items-center gap-2 p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-[13px]"><RefreshCcw size={14} className="animate-spin shrink-0" /> Validating serials…</div>}
              {a.serialValidationErr && <div className="flex items-start gap-2 p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[13px]"><AlertCircle size={14} className="shrink-0 mt-0.5" />{a.serialValidationErr}</div>}
              {a.serialsValidated && <div className="flex items-center gap-2 p-2.5 rounded-xl bg-green-50 border border-green-200 text-green-700 text-[13px]"><CheckCircle2 size={14} className="shrink-0" /> All serials validated — ready to add.</div>}
            </div>
          )}
        </div>
      ) : (
        <div className="p-4 space-y-3">
          <div className={clsx('space-y-3 transition-opacity', a.locationSelected ? 'opacity-100' : 'opacity-40 pointer-events-none')}>
            <Field label="Reason" required>
              <select value={a.removeReason} onChange={e => { a.setRemoveReason(e.target.value); if (e.target.value !== 'Manual FBA') a.setFbaReference('') }} className={selectCls}>
                {REMOVE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </Field>
            {a.removeReason === 'Manual FBA' && (
              <Field label="FBA reference #" required>
                <input type="text" value={a.fbaReference} onChange={e => a.setFbaReference(e.target.value)} placeholder="FBA shipment or reference number…" autoCapitalize="characters" autoCorrect="off" className={inputCls + ' font-mono'} />
              </Field>
            )}
            <div>
              <span className="block text-[12px] font-semibold text-gray-600 mb-1">Serial numbers <span className="text-red-500">*</span></span>
              <SerialInput
                value={a.removeInput}
                onChange={v => { a.setRemoveInput(v); a.setRemoveSuccessMsg(''); a.setRemoveResults(null) }}
                onClear={() => { a.setRemoveInput(''); a.setRemoveResults(null); a.setRemoveErr(''); a.setRemoveSuccessMsg('') }}
                onLookup={a.handleRemoveLookup}
                loading={a.removeLoading}
                textareaRef={a.textareaRef}
                disabled={!a.locationSelected}
                placeholder={a.locationSelected ? 'Scan or paste serial numbers, one per line…' : 'Select a warehouse and location above first…'}
                lookupTone="dark"
              />
            </div>
          </div>
          {a.removeErr && <ErrorNote msg={a.removeErr} onClose={() => a.setRemoveErr('')} />}
          {a.removeSuccessMsg && <SuccessNote msg={a.removeSuccessMsg} onClose={() => a.setRemoveSuccessMsg('')} />}
          {!a.removeResults && !a.removeErr && !a.removeLoading && (
            <EmptyHint icon={<Package size={26} className="mx-auto" />} text={a.locationSelected ? 'Enter serial numbers above and tap Lookup' : 'Select a location first'} />
          )}
          {a.removeResults && (
            <>
              <NotFound items={a.removeResults.notFound} label="Not found at this location" />
              {a.removeResults.found.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-8">No IN_STOCK serials found at this location.</p>
              ) : (
                <div className="rounded-xl border border-red-200 overflow-hidden bg-red-50/30 divide-y divide-red-100">
                  {a.removeResults.found.map(s => (
                    <SerialPick key={s.id} s={s} extra={s.grade ? <GradeBadge grade={s.grade.grade} size="sm" /> : <span className="text-[12px] text-gray-400">—</span>} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </MSheet>
  )
}
