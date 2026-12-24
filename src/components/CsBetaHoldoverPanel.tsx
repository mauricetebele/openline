'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { clsx } from 'clsx'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { renderHoldoverTemplate, type HoldoverSettings, type HoldoverStartMode } from '@/lib/cs-beta/holdover'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const FIELD = 'w-full rounded-md border border-gray-300 dark:border-gray-600 dark:bg-gray-800 px-2.5 py-2 text-base sm:text-sm'

interface CustomWindow {
  id: string
  label: string
  startsAt: string
  endsAt: string
}

interface Status {
  enabled: boolean
  active: boolean
  timezone: string
  startsAtLabel: string | null
  endsAtLabel: string | null
  windowLabel: string | null
}

function toLocalInput(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function CsBetaHoldoverPanel({ inboxHref = '/cs-beta' }: { inboxHref?: string }) {
  const [settings, setSettings] = useState<HoldoverSettings | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [windows, setWindows] = useState<CustomWindow[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')

  const apply = useCallback((d: {
    settings?: HoldoverSettings
    status?: Status
    customWindows?: CustomWindow[]
  }) => {
    if (d.settings) setSettings(d.settings)
    if (d.status) setStatus(d.status)
    if (d.customWindows) setWindows(d.customWindows)
  }, [])

  const load = useCallback(() => {
    setLoading(true)
    return fetch('/api/cs-beta/holdover')
      .then(async r => {
        const d = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(d.error || 'Could not load holdover settings')
        apply(d)
        setError(null)
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not load holdover settings'))
      .finally(() => setLoading(false))
  }, [apply])

  useEffect(() => { load() }, [load])

  const preview = useMemo(() => {
    const template = settings?.messageTemplate ?? ''
    return {
      withName: renderHoldoverTemplate(template, 'Alex Buyer'),
      withoutName: renderHoldoverTemplate(template, ''),
    }
  }, [settings?.messageTemplate])

  function patch<K extends keyof HoldoverSettings>(key: K, value: HoldoverSettings[K]) {
    setSettings(s => s ? { ...s, [key]: value } : s)
  }

  async function save() {
    if (!settings) return
    setSaving(true); setError(null); setNotice(null)
    try {
      const res = await fetch('/api/cs-beta/holdover', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setError(d.error || 'Could not save holdover settings'); return }
      apply(d)
      setNotice('Holdover settings saved.')
    } finally {
      setSaving(false)
    }
  }

  async function addWindow() {
    if (!label.trim() || !startsAt || !endsAt) {
      setError('Add a label, start, and end for the custom window.')
      return
    }
    setError(null)
    const res = await fetch('/api/cs-beta/holdover/windows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: label.trim(),
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
      }),
    })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { setError(d.error || 'Could not add that window'); return }
    setWindows(d.customWindows ?? [])
    setLabel(''); setStartsAt(''); setEndsAt('')
    load()
  }

  async function removeWindow(id: string) {
    const res = await fetch(`/api/cs-beta/holdover/windows/${id}`, { method: 'DELETE' })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { setError(d.error || 'Could not delete that window'); return }
    setWindows(d.customWindows ?? [])
    load()
  }

  if (loading || !settings) {
    return <div className="p-6 text-center text-gray-400"><Loader2 className="animate-spin inline" size={18} /></div>
  }

  return (
    <div className="p-3 sm:p-4 space-y-4 max-w-3xl">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-gray-900 dark:text-white">Holdover Control Panel</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Automatically acknowledge buyer messages that arrive during Shabbat, weekends, or custom holiday windows.
          </p>
        </div>
        <Link href={inboxHref} className="text-sm text-amazon-blue hover:underline shrink-0">Back to inbox</Link>
      </div>

      <div className={clsx(
        'rounded-lg border px-3 py-2.5 text-sm',
        status?.active ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-gray-200 bg-white text-gray-700',
      )}>
        <div className="font-semibold">
          {status?.enabled ? (status.active ? 'Holdover is active now' : 'Holdover is inactive now') : 'Holdover is disabled'}
        </div>
        <div className="text-xs mt-1">
          This week’s window ({status?.timezone}): {status?.startsAtLabel ?? '—'} → {status?.endsAtLabel ?? '—'}
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {notice && <p className="text-sm text-green-700">{notice}</p>}

      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={settings.enabled} onChange={e => patch('enabled', e.target.checked)} />
        Enable holdover auto-replies
      </label>

      <div className="space-y-2">
        <div className="text-sm font-medium">Start</div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="startMode"
            checked={settings.startMode === 'SUNSET'}
            onChange={() => patch('startMode', 'SUNSET' as HoldoverStartMode)}
          />
          Relative to Friday sundown
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="startMode"
            checked={settings.startMode === 'FIXED'}
            onChange={() => patch('startMode', 'FIXED' as HoldoverStartMode)}
          />
          Fixed day and time
        </label>
        {settings.startMode === 'SUNSET' ? (
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-gray-500">Hours before sunset
              <input
                type="number"
                min={0}
                max={24}
                className={FIELD}
                value={Math.floor(settings.sunsetOffsetMinutes / 60)}
                onChange={e => {
                  const hours = Math.max(0, Number(e.target.value) || 0)
                  patch('sunsetOffsetMinutes', hours * 60 + (settings.sunsetOffsetMinutes % 60))
                }}
              />
            </label>
            <label className="text-xs text-gray-500">Minutes
              <input
                type="number"
                min={0}
                max={59}
                className={FIELD}
                value={settings.sunsetOffsetMinutes % 60}
                onChange={e => {
                  const minutes = Math.max(0, Math.min(59, Number(e.target.value) || 0))
                  patch('sunsetOffsetMinutes', Math.floor(settings.sunsetOffsetMinutes / 60) * 60 + minutes)
                }}
              />
            </label>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-gray-500">Start day
              <select className={FIELD} value={settings.startDayOfWeek} onChange={e => patch('startDayOfWeek', Number(e.target.value))}>
                {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select>
            </label>
            <label className="text-xs text-gray-500">Start time
              <input type="time" className={FIELD} value={settings.startTime} onChange={e => patch('startTime', e.target.value)} />
            </label>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-gray-500">End day
          <select className={FIELD} value={settings.endDayOfWeek} onChange={e => patch('endDayOfWeek', Number(e.target.value))}>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </label>
        <label className="text-xs text-gray-500">End time
          <input type="time" className={FIELD} value={settings.endTime} onChange={e => patch('endTime', e.target.value)} />
        </label>
      </div>

      <label className="text-xs text-gray-500">Timezone
        <input className={FIELD} value={settings.timezone} onChange={e => patch('timezone', e.target.value)} />
      </label>

      <label className="text-xs text-gray-500">Message template
        <textarea
          className={FIELD}
          rows={4}
          value={settings.messageTemplate}
          onChange={e => patch('messageTemplate', e.target.value)}
        />
      </label>
      <p className="text-[11px] text-gray-500">Use {'{{buyerName}}'} or #Customer&apos;s Name. If the name is missing, the greeting stays clean.</p>
      <div className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 space-y-2 text-sm">
        <div><span className="text-xs font-semibold text-gray-500">Preview with name</span><p className="whitespace-pre-wrap">{preview.withName}</p></div>
        <div><span className="text-xs font-semibold text-gray-500">Preview without name</span><p className="whitespace-pre-wrap">{preview.withoutName}</p></div>
      </div>

      <button
        type="button"
        onClick={save}
        disabled={saving}
        className="min-h-[44px] px-3 rounded-md bg-amazon-blue text-white text-sm font-medium disabled:opacity-50"
      >
        {saving ? 'Saving…' : 'Save settings'}
      </button>

      <section className="space-y-2 pt-2 border-t border-gray-200">
        <h2 className="text-sm font-semibold">Custom / holiday windows</h2>
        <div className="grid sm:grid-cols-3 gap-2">
          <input className={FIELD} placeholder="Label, e.g. Passover" value={label} onChange={e => setLabel(e.target.value)} />
          <input className={FIELD} type="datetime-local" value={startsAt} onChange={e => setStartsAt(e.target.value)} />
          <input className={FIELD} type="datetime-local" value={endsAt} onChange={e => setEndsAt(e.target.value)} />
        </div>
        <button type="button" onClick={addWindow} className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-md border border-gray-300 text-sm">
          <Plus size={14} /> Add window
        </button>
        <ul className="space-y-2">
          {windows.map(w => (
            <li key={w.id} className="flex items-start gap-2 text-sm border border-gray-200 rounded-md px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{w.label}</div>
                <div className="text-xs text-gray-500">{toLocalInput(w.startsAt).replace('T', ' ')} → {toLocalInput(w.endsAt).replace('T', ' ')}</div>
              </div>
              <button type="button" onClick={() => removeWindow(w.id)} className="text-gray-400 hover:text-red-600" aria-label={`Delete ${w.label}`}>
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
