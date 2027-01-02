'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { clsx } from 'clsx'
import { createUniver, defaultTheme, LocaleType, merge, CommandType } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import sheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US'
import '@univerjs/preset-sheets-core/lib/index.css'
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting'
import sheetsCfEnUS from '@univerjs/preset-sheets-conditional-formatting/locales/en-US'
import '@univerjs/preset-sheets-conditional-formatting/lib/index.css'

type SaveState = 'saved' | 'saving' | 'unsaved'

function emptyWorkbook(id: string, name: string) {
  return {
    id,
    name,
    sheetOrder: ['sheet-01'],
    sheets: {
      'sheet-01': { id: 'sheet-01', name: 'Sheet1', cellData: {}, rowCount: 1000, columnCount: 26 },
    },
  }
}

export default function UniverSheetEditor({ sheetId }: { sheetId: string }) {
  const containerRef = useRef<HTMLDivElement>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const apiRef = useRef<any>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dirtyRef = useRef(false)
  const canEditRef = useRef(false)
  const versionRef = useRef(1)

  const [name, setName] = useState('')
  const [canEdit, setCanEdit] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function doSave() {
    const wb = apiRef.current?.getActiveWorkbook?.()
    if (!wb || !canEditRef.current) return
    let json: string
    try { json = JSON.stringify(wb.save()) } catch { return }
    setSaveState('saving')
    try {
      const res = await fetch(`/api/active-sheets/${sheetId}/snapshot`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot: json, version: versionRef.current }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Save failed')
      versionRef.current = d.version ?? versionRef.current
      dirtyRef.current = false
      setSaveState('saved')
    } catch {
      setSaveState('unsaved')
    }
  }

  function scheduleSave() {
    if (!canEditRef.current) return
    dirtyRef.current = true
    setSaveState('unsaved')
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => { doSave() }, 1200)
  }

  useEffect(() => {
    let disposed = false
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let univerInstance: any = null
    let disposer: { dispose?: () => void } | null = null

    ;(async () => {
      try {
        const res = await fetch(`/api/active-sheets/${sheetId}`)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Could not open sheet')
        if (disposed) return

        setName(data.name || 'Sheet')
        setCanEdit(!!data.canEdit)
        canEditRef.current = !!data.canEdit
        versionRef.current = data.version ?? 1

        let snapshot: Record<string, unknown> | undefined
        if (data.snapshot) { try { snapshot = JSON.parse(data.snapshot) } catch { snapshot = undefined } }

        const { univer, univerAPI } = createUniver({
          locale: LocaleType.EN_US,
          locales: { [LocaleType.EN_US]: merge({}, sheetsCoreEnUS, sheetsCfEnUS) },
          theme: defaultTheme,
          presets: [
            UniverSheetsCorePreset({ container: containerRef.current!, header: true, footer: true }),
            UniverSheetsConditionalFormattingPreset(),
          ],
        })
        if (disposed) { univer.dispose(); return }
        univerInstance = univer
        apiRef.current = univerAPI

        const fWorkbook = univerAPI.createWorkbook(snapshot ?? emptyWorkbook(sheetId, data.name || 'Sheet'))
        setLoading(false)

        // Autosave on data mutations (debounced). onCommandExecuted lives on the
        // workbook facade (FWorkbook) in Univer 1.7, not on FUniver.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const onCmd: any = fWorkbook?.onCommandExecuted ?? univerAPI?.onCommandExecuted
        if (canEditRef.current && typeof onCmd === 'function') {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          disposer = onCmd.call(fWorkbook ?? univerAPI, (command: any) => {
            if (command?.type === CommandType.MUTATION) scheduleSave()
          })
        }
      } catch (e) {
        if (!disposed) { setError(e instanceof Error ? e.message : 'Could not open sheet'); setLoading(false) }
      }
    })()

    return () => {
      disposed = true
      if (saveTimer.current) clearTimeout(saveTimer.current)
      if (dirtyRef.current) doSave()
      try { disposer?.dispose?.() } catch { /* noop */ }
      try { univerInstance?.dispose() } catch { /* noop */ }
      apiRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetId])

  // Save on tab close / navigation.
  useEffect(() => {
    const onHide = () => { if (dirtyRef.current) doSave() }
    window.addEventListener('beforeunload', onHide)
    return () => window.removeEventListener('beforeunload', onHide)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function rename(next: string) {
    const trimmed = next.trim()
    if (!trimmed || trimmed === name || !canEdit) { setName(name); return }
    try {
      const res = await fetch(`/api/active-sheets/${sheetId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      })
      const d = await res.json().catch(() => ({}))
      if (res.ok) { setName(d.name ?? trimmed); versionRef.current = d.version ?? versionRef.current }
    } catch { /* keep local name */ }
  }

  return (
    <div className="flex flex-col" style={{ height: 'calc(100dvh - 3.5rem)' }}>
      <div className="shrink-0 border-b border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-950 px-3 py-1.5 flex items-center gap-2">
        <Link href="/active-sheets" className="btn-ghost !px-2 !py-1.5" title="Back" onMouseDown={(e) => e.preventDefault()}>
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <input
          className="input !py-1.5 max-w-xs font-medium"
          value={name}
          disabled={!canEdit}
          onChange={(e) => setName(e.target.value)}
          onBlur={(e) => rename(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
        <span className={clsx(
          'text-xs font-medium px-2 py-1 rounded-full',
          saveState === 'saved' && 'bg-emerald-50 text-emerald-700',
          saveState === 'saving' && 'bg-blue-50 text-blue-700',
          saveState === 'unsaved' && 'bg-amber-50 text-amber-800',
        )}>
          {saveState === 'saving' ? 'Saving…' : saveState === 'unsaved' ? 'Unsaved changes' : 'Saved'}
        </span>
        {!canEdit && <span className="text-xs text-gray-500">View only</span>}
      </div>

      {error ? (
        <div className="p-6 text-sm text-red-800">{error}</div>
      ) : (
        <div className="relative flex-1 min-h-0">
          <div ref={containerRef} className="absolute inset-0" />
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 text-gray-500 bg-white dark:bg-gray-950">
              <Loader2 className="h-5 w-5 animate-spin" /> Opening spreadsheet…
            </div>
          )}
        </div>
      )}
    </div>
  )
}
