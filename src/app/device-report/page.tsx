'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Printer, Loader2, CheckCircle2, XCircle, MinusCircle } from 'lucide-react'
import { clsx } from 'clsx'

interface Report {
  query: string
  identity: { serialNumber: string | null; imei: string | null; imei2: string | null; meid: string | null; marketingName: string | null; productType: string | null; modelNumber: string | null; regionName: string | null; iosVersion: string | null; activationState: string | null; scannedAt: string } | null
  battery: { healthPct: number | null; cycleCount: number | null; designCapacity: number | null; fullCapacity: number | null } | null
  functional: { overallStatus: string; passCount: number; failCount: number; skipCount: number; appVersion: string | null; testedAt: string; results: { key: string; label?: string; status: string; detail?: string }[] } | null
  sickw: { service: string; status: string; at: string }[]
  inventory: { serialNumber: string | null; grade: string | null; batteryHealthPct: number | null; status: string; sku: string | null } | null
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="flex justify-between gap-4 py-1 border-b border-gray-100 last:border-0"><span className="text-gray-500">{label}</span><span className="font-medium text-gray-900 text-right">{value ?? '—'}</span></div>
}

function ReportInner() {
  const sp = useSearchParams()
  const q = sp.get('q') ?? ''
  const [data, setData] = useState<Report | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!q) { setErr('No device specified'); setLoading(false); return }
    fetch(`/api/devices/report?q=${encodeURIComponent(q)}`, { cache: 'no-store' })
      .then(r => r.ok ? r.json() : r.json().then(j => Promise.reject(j.error)))
      .then(setData).catch(e => setErr(typeof e === 'string' ? e : 'Failed to load')).finally(() => setLoading(false))
  }, [q])

  if (loading) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-gray-400" /></div>
  if (err || !data) return <div className="min-h-screen flex items-center justify-center text-gray-500">{err ?? 'Not found'}</div>

  const id = data.identity
  const health = data.battery?.healthPct ?? data.inventory?.batteryHealthPct ?? null

  return (
    <div className="min-h-screen bg-gray-100 print:bg-white py-6 px-4">
      <div className="max-w-2xl mx-auto bg-white rounded-xl shadow print:shadow-none border border-gray-200 print:border-0 p-6">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-gray-200 pb-3 mb-4">
          <div>
            <h1 className="text-xl font-bold text-gray-900">Device Diagnostic Report</h1>
            <p className="text-sm text-gray-500">{id?.marketingName || id?.productType || 'Device'}{id?.modelNumber ? ` · ${id.modelNumber}` : ''}</p>
          </div>
          <div className="text-right">
            {data.inventory?.grade && <div className="inline-flex items-center justify-center text-lg font-black w-10 h-10 rounded-lg bg-amazon-blue/10 text-amazon-blue">{data.inventory.grade}</div>}
            <button onClick={() => window.print()} className="print:hidden mt-2 flex items-center gap-1.5 text-xs text-amazon-blue hover:underline"><Printer size={13} /> Print</button>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-6">
          {/* Identity */}
          <section>
            <h2 className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1">Identity</h2>
            <div className="text-sm">
              <Row label="Serial" value={id?.serialNumber} />
              <Row label="IMEI" value={id?.imei} />
              {id?.imei2 && <Row label="IMEI 2" value={id.imei2} />}
              <Row label="Model #" value={id?.modelNumber} />
              <Row label="Region" value={id?.regionName} />
              <Row label="iOS" value={id?.iosVersion} />
              <Row label="Activation" value={id?.activationState} />
              {data.inventory?.sku && <Row label="SKU" value={data.inventory.sku} />}
            </div>
          </section>

          {/* Battery */}
          <section>
            <h2 className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1">Battery</h2>
            <div className="text-sm">
              <Row label="Health" value={health != null ? <span className={clsx(health >= 85 ? 'text-green-600' : health >= 80 ? 'text-amber-600' : 'text-red-600')}>{health}%</span> : '—'} />
              <Row label="Cycle count" value={data.battery?.cycleCount} />
              <Row label="Capacity" value={data.battery?.fullCapacity && data.battery?.designCapacity ? `${data.battery.fullCapacity}/${data.battery.designCapacity} mAh` : null} />
            </div>
          </section>
        </div>

        {/* Functional tests */}
        <section className="mt-5">
          <h2 className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1.5">
            Functional tests {data.functional && <span className={clsx('ml-1 text-[11px] px-1.5 py-0.5 rounded font-semibold', data.functional.overallStatus === 'PASS' ? 'bg-green-100 text-green-800' : data.functional.overallStatus === 'FAIL' ? 'bg-red-100 text-red-800' : 'bg-gray-100 text-gray-600')}>{data.functional.overallStatus}</span>}
          </h2>
          {!data.functional ? <p className="text-sm text-gray-400">No on-device test run yet.</p> : (
            <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
              {data.functional.results.map(r => (
                <div key={r.key} className="flex items-center gap-1.5 py-0.5">
                  {r.status === 'pass' ? <CheckCircle2 size={14} className="text-green-500 shrink-0" /> : r.status === 'fail' ? <XCircle size={14} className="text-red-500 shrink-0" /> : <MinusCircle size={14} className="text-gray-300 shrink-0" />}
                  <span className="text-gray-700 truncate">{r.label || r.key}</span>
                  {r.detail && <span className="text-[11px] text-gray-400 truncate">· {r.detail}</span>}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* SICKW */}
        <section className="mt-5">
          <h2 className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1.5">Carrier / Lock checks (SICKW)</h2>
          {data.sickw.length === 0 ? <p className="text-sm text-gray-400">No checks on record.</p> : (
            <div className="flex flex-wrap gap-1.5">
              {data.sickw.map(s => (
                <span key={s.service} className={clsx('text-[11px] px-2 py-0.5 rounded-full border', s.status === 'success' ? 'bg-slate-50 border-slate-200 text-slate-700' : 'bg-red-50 border-red-200 text-red-700')}>{s.service}</span>
              ))}
            </div>
          )}
        </section>

        <p className="mt-6 pt-3 border-t border-gray-100 text-[10px] text-gray-400">
          Generated {new Date().toLocaleString()} · Open Line Mobility · scan {id?.scannedAt ? new Date(id.scannedAt).toLocaleString() : 'n/a'}
        </p>
      </div>
    </div>
  )
}

export default function DeviceReportPage() {
  return <Suspense fallback={<div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-gray-400" /></div>}><ReportInner /></Suspense>
}
