'use client'
import { useRef, useState } from 'react'
import { clsx } from 'clsx'
import { X, Plus, Trash2, Loader2, CheckCircle2, AlertTriangle, PackageCheck } from 'lucide-react'

const RETURN_GRADES = ['A', 'B', 'C', 'D', 'Damaged'] as const
const gradeSel: Record<string, string> = {
  A: 'bg-green-600 border-green-600 text-white',
  B: 'bg-sky-600 border-sky-600 text-white',
  C: 'bg-amber-500 border-amber-500 text-white',
  D: 'bg-orange-600 border-orange-600 text-white',
  Damaged: 'bg-red-600 border-red-600 text-white',
}
const FUNCTIONING = [
  { value: 'YES', label: 'Functioning', sel: 'bg-green-600 border-green-600 text-white' },
  { value: 'NO', label: 'Not functioning', sel: 'bg-red-600 border-red-600 text-white' },
  { value: 'NA', label: 'N/A', sel: 'bg-gray-500 border-gray-500 text-white' },
] as const

type Func = '' | 'YES' | 'NO' | 'NA'
interface Unit {
  key: string
  serial: string
  grade: string
  functioning: Func
  issueNote: string
  check: 'idle' | 'checking' | 'exists' | 'missing'
  sku: string | null
}
let uk = 0
const blankUnit = (): Unit => ({ key: `u${++uk}`, serial: '', grade: '', functioning: '', issueNote: '', check: 'idle', sku: null })

export default function ProcessReturnModal({
  trackingNumber,
  carrier,
  orderId,
  onClose,
  onSaved,
}: {
  trackingNumber: string
  carrier: string | null
  orderId: string
  onClose: () => void
  onSaved: () => void
}) {
  const [tn, setTn] = useState(trackingNumber)
  const [car, setCar] = useState(carrier || 'UPS')
  const [note, setNote] = useState('')
  const [units, setUnits] = useState<Unit[]>([blankUnit()])
  const [saving, setSaving] = useState<false | 'save' | 'draft'>(false)
  const [error, setError] = useState<string | null>(null)
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  function patch(key: string, p: Partial<Unit>) {
    setUnits(prev => prev.map(u => u.key === key ? { ...u, ...p } : u))
  }
  function onSerial(key: string, val: string) {
    patch(key, { serial: val, check: val.trim() ? 'checking' : 'idle', sku: null, grade: '', functioning: '', issueNote: '' })
    clearTimeout(timers.current[key])
    if (!val.trim()) return
    timers.current[key] = setTimeout(async () => {
      try {
        const r = await fetch(`/api/process-returns/serial-check?sn=${encodeURIComponent(val.trim())}`)
        const d = await r.json()
        patch(key, { check: d.exists ? 'exists' : 'missing', sku: d.sku ?? null })
      } catch {
        patch(key, { check: 'idle' })
      }
    }, 450)
  }

  async function submit(completed: boolean) {
    setError(null)
    const payloadUnits = units
      .map(u => ({
        serialNumber: u.serial.trim(),
        grade: u.grade || null,
        functioning: u.functioning || null,
        issueNote: u.functioning === 'NO' ? (u.issueNote.trim() || null) : null,
      }))
      .filter(u => u.serialNumber)
    if (completed) {
      if (!tn.trim()) { setError('Tracking number is required'); return }
      if (!car.trim()) { setError('Carrier is required'); return }
      if (payloadUnits.length === 0) { setError('Add at least one unit with a serial number'); return }
    }
    setSaving(completed ? 'save' : 'draft')
    try {
      const r = await fetch('/api/process-returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackingNumber: tn.trim(), carrier: car.trim(), note: note.trim() || null, completed, units: payloadUnits }),
      })
      if (!r.ok) {
        const d = await r.json().catch(() => ({}))
        setError(d?.error ?? 'Could not save the return')
        return
      }
      onSaved()
      onClose()
    } catch {
      setError('Could not save the return')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={() => !saving && onClose()}>
      <div className="w-full max-w-lg bg-white dark:bg-gray-900 sm:rounded-2xl shadow-2xl max-h-[92vh] flex flex-col" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-200 dark:border-gray-800">
          <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-indigo-600 text-white"><PackageCheck size={16} /></span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Process Return</h2>
            <p className="text-[11px] text-gray-400 font-mono truncate">{orderId}</p>
          </div>
          <button onClick={onClose} disabled={!!saving} className="ml-auto h-8 w-8 inline-flex items-center justify-center text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"><X size={18} /></button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="sm:col-span-2 block">
              <span className="text-[11px] font-medium text-gray-500 uppercase tracking-wide">Return Tracking #</span>
              <input value={tn} onChange={e => setTn(e.target.value)} className="mt-1 w-full text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 font-mono outline-none focus:ring-1 focus:ring-indigo-500" />
            </label>
            <label className="block">
              <span className="text-[11px] font-medium text-gray-500 uppercase tracking-wide">Carrier</span>
              <input value={car} onChange={e => setCar(e.target.value)} className="mt-1 w-full text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 outline-none focus:ring-1 focus:ring-indigo-500" />
            </label>
          </div>

          {/* Units */}
          <div className="space-y-3">
            {units.map((u, i) => (
              <div key={u.key} className="rounded-xl border border-gray-200 dark:border-gray-800 p-3 space-y-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold text-gray-500">Unit {i + 1}</span>
                  {units.length > 1 && (
                    <button onClick={() => setUnits(prev => prev.filter(x => x.key !== u.key))} className="ml-auto text-gray-400 hover:text-red-600"><Trash2 size={14} /></button>
                  )}
                </div>
                <div className="relative">
                  <input
                    value={u.serial}
                    onChange={e => onSerial(u.key, e.target.value)}
                    placeholder="Serial number"
                    className="w-full text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 font-mono outline-none focus:ring-1 focus:ring-indigo-500"
                  />
                  {u.serial.trim() && (
                    <div className="mt-1 text-[11px] flex items-center gap-1">
                      {u.check === 'checking' && <span className="text-gray-400 inline-flex items-center gap-1"><Loader2 size={11} className="animate-spin" /> checking…</span>}
                      {u.check === 'exists' && <span className="text-emerald-600 inline-flex items-center gap-1"><CheckCircle2 size={11} /> In system{u.sku ? ` · ${u.sku}` : ''}</span>}
                      {u.check === 'missing' && <span className="text-amber-600 inline-flex items-center gap-1"><AlertTriangle size={11} /> Not in system</span>}
                    </div>
                  )}
                </div>

                <div>
                  <span className="text-[11px] font-medium text-gray-500 uppercase tracking-wide">Grade</span>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {RETURN_GRADES.map(g => (
                      <button
                        key={g}
                        onClick={() => patch(u.key, { grade: u.grade === g ? '' : g })}
                        className={clsx('px-2.5 py-1 rounded-md border text-xs font-semibold', u.grade === g ? gradeSel[g] : 'border-gray-300 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800')}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="text-[11px] font-medium text-gray-500 uppercase tracking-wide">Functional check</span>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {FUNCTIONING.map(f => (
                      <button
                        key={f.value}
                        onClick={() => patch(u.key, { functioning: u.functioning === f.value ? '' : f.value, issueNote: f.value === 'NO' ? u.issueNote : '' })}
                        className={clsx('px-2.5 py-1 rounded-md border text-xs font-medium', u.functioning === f.value ? f.sel : 'border-gray-300 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800')}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {u.functioning === 'NO' && (
                  <textarea
                    value={u.issueNote}
                    onChange={e => patch(u.key, { issueNote: e.target.value })}
                    rows={2}
                    placeholder="Describe the issue…"
                    className="w-full text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 outline-none focus:ring-1 focus:ring-indigo-500 resize-y"
                  />
                )}
              </div>
            ))}
            <button onClick={() => setUnits(prev => [...prev, blankUnit()])} className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline">
              <Plus size={13} /> Add another unit
            </button>
          </div>

          <label className="block">
            <span className="text-[11px] font-medium text-gray-500 uppercase tracking-wide">Note (optional)</span>
            <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="Anything the administrator should know…" className="mt-1 w-full text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 outline-none focus:ring-1 focus:ring-indigo-500 resize-y" />
          </label>

          {error && (
            <div className="flex items-center gap-2 text-sm text-red-600 bg-red-50 dark:bg-red-500/10 rounded-md px-3 py-2"><AlertTriangle size={15} /> {error}</div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-gray-200 dark:border-gray-800">
          <button onClick={() => submit(false)} disabled={!!saving} className="text-sm px-3 py-1.5 rounded-lg font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50">
            {saving === 'draft' ? <Loader2 size={14} className="animate-spin" /> : 'Resume Later'}
          </button>
          <button onClick={() => submit(true)} disabled={!!saving} className="inline-flex items-center gap-1.5 text-sm px-4 py-1.5 rounded-lg font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
            {saving === 'save' ? <Loader2 size={14} className="animate-spin" /> : <PackageCheck size={15} />}
            Save to Process Returns
          </button>
        </div>
      </div>
    </div>
  )
}
