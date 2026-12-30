'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  ArrowLeft, Download, Loader2, Plus, Share2, Trash2, Upload, Users,
  Bold, Italic, Underline, Strikethrough, AlignLeft, AlignCenter, AlignRight,
  Sigma, Baseline, PaintBucket, Eraser, CopyCheck,
} from 'lucide-react'
import { toast } from 'sonner'
import { clsx } from 'clsx'
import * as XLSX from 'xlsx'
import {
  AUTOSAVE_DEBOUNCE_MS,
  MAX_ROW_COUNT,
  POLL_INTERVAL_MS,
  cellKey,
  colLabel,
  mergeRemoteCells,
  parseClipboardGrid,
  patchesFromPaste,
} from '@/lib/active-sheets'
import { buildDisplayMap, colToIndex } from '@/lib/active-sheets-formula'

// Per-cell text formatting. Stored as a compact JSON blob in active_sheet_cells.format.
type CellFormat = {
  b?: boolean          // bold
  i?: boolean          // italic
  u?: boolean          // underline
  s?: boolean          // strikethrough
  ff?: string          // font-family key (see FONTS)
  fs?: number          // font size (px)
  color?: string       // text color
  bg?: string          // fill color
  align?: 'left' | 'center' | 'right'
}

const FONTS: Record<string, string> = {
  sans: 'ui-sans-serif, system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, Menlo, Consolas, monospace',
  arial: 'Arial, Helvetica, sans-serif',
  georgia: 'Georgia, serif',
  times: '"Times New Roman", Times, serif',
  courier: '"Courier New", Courier, monospace',
  verdana: 'Verdana, Geneva, sans-serif',
}
const FONT_OPTIONS: Array<[string, string]> = [
  ['', 'Default'], ['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Mono'],
  ['arial', 'Arial'], ['georgia', 'Georgia'], ['times', 'Times'], ['courier', 'Courier'], ['verdana', 'Verdana'],
]
const FONT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32]
const SWATCHES = ['#000000', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#6b7280', '#ffffff']

function parseFormat(raw?: string | null): CellFormat | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw)
    return o && typeof o === 'object' && Object.keys(o).length ? (o as CellFormat) : null
  } catch { return null }
}
function normalizeFormat(f: CellFormat): CellFormat | null {
  const out: CellFormat = {}
  if (f.b) out.b = true
  if (f.i) out.i = true
  if (f.u) out.u = true
  if (f.s) out.s = true
  if (f.ff) out.ff = f.ff
  if (f.fs) out.fs = f.fs
  if (f.color) out.color = f.color
  if (f.bg) out.bg = f.bg
  if (f.align && f.align !== 'left') out.align = f.align
  return Object.keys(out).length ? out : null
}
function serializeFormat(f: CellFormat | null): string | null {
  return f ? JSON.stringify(f) : null
}
// Distinct colors for each referenced range in a formula (Excel-style).
const REF_COLORS = ['#2563eb', '#16a34a', '#db2777', '#ea580c', '#7c3aed', '#0891b2']
function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

function cellTextStyle(f?: CellFormat): CSSProperties {
  if (!f) return {}
  const s: CSSProperties = {}
  if (f.b) s.fontWeight = 700
  if (f.i) s.fontStyle = 'italic'
  const deco = [f.u ? 'underline' : '', f.s ? 'line-through' : ''].filter(Boolean).join(' ')
  if (deco) s.textDecoration = deco
  if (f.ff) s.fontFamily = FONTS[f.ff] ?? f.ff
  if (f.fs) s.fontSize = f.fs
  if (f.color) s.color = f.color
  return s
}

type Access = 'OWNER' | 'EDIT' | 'VIEW'
type SaveState = 'saved' | 'saving' | 'unsaved' | 'error'
type ShareRow = { userId: string; name: string; email: string; permission: 'VIEW' | 'EDIT' }
type TeamUser = { id: string; name: string; email: string }
type Viewer = { id: string; name: string }

function cellsToMap(cells: Array<{ row: number; col: number; value: string }>): Record<string, string> {
  const map: Record<string, string> = {}
  for (const cell of cells) {
    if (cell.value) map[cellKey(cell.row, cell.col)] = cell.value
  }
  return map
}

function FmtBtn({ active, onClick, title, children }: { active: boolean; onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={clsx(
        'inline-flex items-center justify-center rounded px-1.5 py-1 transition-colors',
        active
          ? 'bg-amazon-blue/20 text-amazon-blue'
          : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800',
      )}
    >
      {children}
    </button>
  )
}

function formatsFromCells(cells: Array<{ row: number; col: number; format?: string | null }>): Record<string, CellFormat> {
  const map: Record<string, CellFormat> = {}
  for (const c of cells) {
    const f = parseFormat(c.format)
    if (f) map[cellKey(c.row, c.col)] = f
  }
  return map
}

// Sync returns a full snapshot, so rebuild formats from it while keeping any
// cell with a pending local change (or the one being edited) untouched.
function mergeRemoteFormats(
  local: Record<string, CellFormat>,
  remote: Array<{ row: number; col: number; format?: string | null }>,
  opts: { pendingKeys: Iterable<string>; editingKey?: string | null },
): Record<string, CellFormat> {
  const pending = new Set(opts.pendingKeys)
  if (opts.editingKey) pending.add(opts.editingKey)
  const next: Record<string, CellFormat> = {}
  for (const k of pending) if (local[k]) next[k] = local[k]
  for (const c of remote) {
    const key = cellKey(c.row, c.col)
    if (pending.has(key)) continue
    const f = parseFormat(c.format)
    if (f) next[key] = f
  }
  return next
}

export default function ActiveSheetEditor({ sheetId }: { sheetId: string }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const gridRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<Map<string, { row: number; col: number; value: string; format?: string | null }>>(new Map())
  const editingKeyRef = useRef<string | null>(null)
  const versionRef = useRef(1)
  const canEditRef = useRef(false)
  const sizeRef = useRef({ rowCount: 40, colCount: 8 })

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [setupRequired, setSetupRequired] = useState(false)
  const [name, setName] = useState('')
  const [nameDraft, setNameDraft] = useState('')
  const [access, setAccess] = useState<Access>('VIEW')
  const [canEdit, setCanEdit] = useState(false)
  const [canManage, setCanManage] = useState(false)
  const [rowCount, setRowCount] = useState(40)
  const [colCount, setColCount] = useState(8)
  const [cells, setCells] = useState<Record<string, string>>({})
  const [formats, setFormats] = useState<Record<string, CellFormat>>({})
  const cellsRef = useRef<Record<string, string>>({})
  const formatsRef = useRef<Record<string, CellFormat>>({})
  const [selected, setSelected] = useState({ row: 0, col: 0 })
  // Excel-style rectangular selection (anchor = where the drag/extend started).
  const [range, setRange] = useState({ r1: 0, c1: 0, r2: 0, c2: 0 })
  const draggingRef = useRef(false)
  const anchorRef = useRef({ row: 0, col: 0 })
  const cellInputRef = useRef<HTMLInputElement | null>(null)
  // Pending cut (source range cleared on next paste) + Excel-style "point to a
  // cell while writing a formula" drag state.
  const cutRef = useRef<{ top: number; left: number; bottom: number; right: number } | null>(null)
  const refDragRef = useRef<{ anchorR: number; anchorC: number; prefix: string; suffix: string } | null>(null)
  // Custom column widths / row heights + the "marching ants" copied range.
  const [colWidths, setColWidths] = useState<Record<number, number>>({})
  const [rowHeights, setRowHeights] = useState<Record<number, number>>({})
  const rowH = useCallback((r: number) => rowHeights[r] ?? 32, [rowHeights])
  const resizeRowRef = useRef<{ row: number; startY: number; startH: number } | null>(null)
  const [clip, setClip] = useState<{ top: number; left: number; bottom: number; right: number } | null>(null)
  const [antsBox, setAntsBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const resizeRef = useRef<{ col: number; startX: number; startW: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const colW = useCallback((c: number) => colWidths[c] ?? 120, [colWidths])
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  // True while the formula bar (above the grid) is driving the edit, so the
  // in-cell input doesn't steal focus mid-type.
  const [barMode, setBarMode] = useState(false)
  // Transient "highlight duplicates" result (cell keys), client-only.
  const [dupCells, setDupCells] = useState<Set<string>>(new Set())
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [viewers, setViewers] = useState<Viewer[]>([])
  const [ownerName, setOwnerName] = useState('')
  const [shares, setShares] = useState<ShareRow[]>([])
  const [shareOpen, setShareOpen] = useState(false)
  const [team, setTeam] = useState<TeamUser[]>([])
  const [shareDraft, setShareDraft] = useState<Record<string, 'VIEW' | 'EDIT' | ''>>({})
  const [shareLoading, setShareLoading] = useState(false)

  canEditRef.current = canEdit
  cellsRef.current = cells
  formatsRef.current = formats
  sizeRef.current = { rowCount, colCount }
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  editingKeyRef.current = editing ? cellKey(selected.row, selected.col) : null

  const applySheet = useCallback((data: {
    name: string
    access: Access
    canEdit: boolean
    canManage: boolean
    rowCount: number
    colCount: number
    version: number
    ownerName?: string
    cells: Array<{ row: number; col: number; value: string; format?: string | null }>
    shares?: ShareRow[]
    viewers?: Viewer[]
  }, replaceCells: boolean) => {
    setName(data.name)
    setNameDraft(data.name)
    setAccess(data.access)
    setCanEdit(data.canEdit)
    setCanManage(data.canManage)
    setRowCount(data.rowCount)
    setColCount(data.colCount)
    versionRef.current = data.version
    if (data.ownerName) setOwnerName(data.ownerName)
    if (data.shares) setShares(data.shares)
    if (data.viewers) setViewers(data.viewers)
    if (replaceCells) {
      setCells((prev) => mergeRemoteCells(prev, flattenSnapshot(data.cells, data.rowCount, data.colCount, prev), {
        pendingKeys: Array.from(pendingRef.current.keys()),
        editingKey: editingKeyRef.current,
      }))
      setFormats((prev) => mergeRemoteFormats(prev, data.cells, {
        pendingKeys: Array.from(pendingRef.current.keys()),
        editingKey: editingKeyRef.current,
      }))
    }
  }, [])

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch(`/api/active-sheets/${sheetId}`)
      const data = await res.json().catch(() => ({}))
      if (res.status === 503 && data.setupRequired) {
        setSetupRequired(true)
        return
      }
      if (!res.ok) throw new Error(data.error || 'Could not open sheet')
      setSetupRequired(false)
      setCells(cellsToMap(data.cells ?? []))
      setFormats(formatsFromCells(data.cells ?? []))
      applySheet(data, false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open sheet')
    } finally {
      setLoading(false)
    }
  }, [applySheet, sheetId])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (searchParams.get('share') === '1' && canManage) setShareOpen(true)
  }, [searchParams, canManage])

  useEffect(() => {
    if (!shareOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShareOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shareOpen])

  const flushSave = useCallback(async () => {
    if (!canEditRef.current) return
    const patches = Array.from(pendingRef.current.values())
    if (patches.length === 0) {
      setSaveState('saved')
      return
    }
    pendingRef.current = new Map()
    setSaveState('saving')
    try {
      const res = await fetch(`/api/active-sheets/${sheetId}/cells`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patches,
          rowCount: sizeRef.current.rowCount,
          colCount: sizeRef.current.colCount,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Save failed')
      versionRef.current = data.version ?? versionRef.current
      if (data.rowCount) setRowCount(data.rowCount)
      if (data.colCount) setColCount(data.colCount)
      setSaveState(pendingRef.current.size ? 'unsaved' : 'saved')
    } catch (err) {
      for (const patch of patches) pendingRef.current.set(cellKey(patch.row, patch.col), patch)
      setSaveState('error')
      toast.error(err instanceof Error ? err.message : 'Save failed')
    }
  }, [sheetId])

  // Write a cell's full state (value + format) and queue it for save.
  const queueCell = useCallback((row: number, col: number, value: string, format: CellFormat | null) => {
    if (!canEditRef.current) return
    const key = cellKey(row, col)
    setCells((prev) => {
      const next = { ...prev }
      if (value) next[key] = value
      else delete next[key]
      return next
    })
    setFormats((prev) => {
      const next = { ...prev }
      if (format) next[key] = format
      else delete next[key]
      return next
    })
    pendingRef.current.set(key, { row, col, value, format: serializeFormat(format) })
    setSaveState('unsaved')
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => { flushSave() }, AUTOSAVE_DEBOUNCE_MS)
  }, [flushSave])

  // A plain content edit/clear — keeps the cell's existing formatting.
  const queuePatch = useCallback((row: number, col: number, value: string) => {
    queueCell(row, col, value, formatsRef.current[cellKey(row, col)] ?? null)
  }, [queueCell])

  useEffect(() => {
    const onHide = () => { if (pendingRef.current.size) flushSave() }
    window.addEventListener('beforeunload', onHide)
    return () => {
      window.removeEventListener('beforeunload', onHide)
      if (saveTimer.current) clearTimeout(saveTimer.current)
      if (pendingRef.current.size) flushSave()
    }
  }, [flushSave])

  useEffect(() => {
    if (loading || setupRequired) return
    let cancelled = false
    const tick = async () => {
      try {
        const res = await fetch(`/api/active-sheets/${sheetId}/sync?since=${versionRef.current}`)
        if (!res.ok || cancelled) return
        const data = await res.json()
        if (cancelled) return
        setViewers(data.viewers ?? [])
        if (data.unchanged) return
        applySheet(data, true)
      } catch {
        /* keep the last good snapshot */
      }
    }
    const id = setInterval(tick, POLL_INTERVAL_MS)
    return () => { cancelled = true; clearInterval(id) }
  }, [applySheet, loading, setupRequired, sheetId])

  const move = useCallback((dRow: number, dCol: number) => {
    const cur = selectedRef.current
    const target = cur.row + dRow
    // Auto-grow downward past the last row, Excel-style (no 40-row wall).
    if (dRow > 0 && target > sizeRef.current.rowCount - 1 && sizeRef.current.rowCount < MAX_ROW_COUNT) {
      const newCount = Math.min(MAX_ROW_COUNT, target + 1)
      sizeRef.current = { ...sizeRef.current, rowCount: newCount }
      setRowCount(newCount)
    }
    const row = Math.min(sizeRef.current.rowCount - 1, Math.max(0, target))
    const col = Math.min(sizeRef.current.colCount - 1, Math.max(0, cur.col + dCol))
    anchorRef.current = { row, col }
    setSelected({ row, col })
    setRange({ r1: row, c1: col, r2: row, c2: col }) // moving collapses the selection
    setEditing(false)
  }, [])

  // Excel-style selection: normalized rectangle + helpers.
  const norm = useMemo(() => ({
    top: Math.min(range.r1, range.r2), bottom: Math.max(range.r1, range.r2),
    left: Math.min(range.c1, range.c2), right: Math.max(range.c1, range.c2),
  }), [range])
  const isMulti = norm.top !== norm.bottom || norm.left !== norm.right

  // Computed display values: cells beginning with "=" are formulas evaluated
  // from the raw cell map (refs, ranges, arithmetic, SUM/IF/… — see
  // active-sheets-formula). The stored value stays the raw formula; only what we
  // paint is the result.
  const displayMap = useMemo(
    () => buildDisplayMap((r, c) => cells[cellKey(r, c)] ?? '', rowCount, colCount),
    [cells, rowCount, colCount],
  )

  // Apply a formatting change across the current selection (values preserved).
  const applyFormat = useCallback((mut: (f: CellFormat) => CellFormat) => {
    if (!canEditRef.current) return
    for (let r = norm.top; r <= norm.bottom; r++)
      for (let c = norm.left; c <= norm.right; c++) {
        const key = cellKey(r, c)
        const next = normalizeFormat(mut({ ...(formatsRef.current[key] ?? {}) }))
        queueCell(r, c, cellsRef.current[key] ?? '', next)
      }
  }, [norm, queueCell])

  // While a formula is being typed/pointed, light up every cell it references —
  // each distinct range in its own color, like Excel.
  const refCellColors = useMemo(() => {
    const map = new Map<string, string>()
    if (!editing || !editValue.trimStart().startsWith('=')) return map
    const re = /([A-Za-z]{1,3})(\d{1,7})(?::([A-Za-z]{1,3})(\d{1,7}))?/g
    const seen = new Map<string, string>()
    let m: RegExpExecArray | null
    let idx = 0
    while ((m = re.exec(editValue))) {
      const r1 = parseInt(m[2], 10) - 1
      const c1 = colToIndex(m[1])
      const r2 = m[4] != null ? parseInt(m[4], 10) - 1 : r1
      const c2 = m[3] != null ? colToIndex(m[3]) : c1
      const top = Math.min(r1, r2), bottom = Math.max(r1, r2)
      const left = Math.min(c1, c2), right = Math.max(c1, c2)
      const rangeKey = `${top}-${left}-${bottom}-${right}`
      let color = seen.get(rangeKey)
      if (!color) { color = REF_COLORS[idx % REF_COLORS.length]; seen.set(rangeKey, color); idx++ }
      for (let r = top; r <= bottom; r++)
        for (let c = left; c <= right; c++) map.set(cellKey(r, c), color)
    }
    return map
  }, [editing, editValue])

  const selectCell = useCallback((row: number, col: number) => {
    anchorRef.current = { row, col }
    setSelected({ row, col })
    setRange({ r1: row, c1: col, r2: row, c2: col })
  }, [])
  const extendTo = useCallback((row: number, col: number) => {
    const a = anchorRef.current
    setSelected({ row, col })
    setRange({ r1: a.row, c1: a.col, r2: row, c2: col })
    setEditing(false)
  }, [])

  // End any range drag when the mouse is released anywhere.
  useEffect(() => {
    const up = () => { draggingRef.current = false; refDragRef.current = null }
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  // Keep the grid focused during a multi-cell selection so copy/delete/arrow work.
  useEffect(() => { if (isMulti) gridRef.current?.focus() }, [isMulti])

  const copySelection = useCallback(() => {
    const lines: string[] = []
    for (let r = norm.top; r <= norm.bottom; r++) {
      const row: string[] = []
      for (let c = norm.left; c <= norm.right; c++) row.push(cells[cellKey(r, c)] ?? '')
      lines.push(row.join('\t'))
    }
    navigator.clipboard?.writeText(lines.join('\n')).catch(() => {})
    setClip({ top: norm.top, left: norm.left, bottom: norm.bottom, right: norm.right }) // marching ants
  }, [cells, norm])

  // Cut = copy + remember the source so the next paste clears it (Excel move).
  const cutSelection = useCallback(() => {
    copySelection()
    cutRef.current = { top: norm.top, left: norm.left, bottom: norm.bottom, right: norm.right }
  }, [copySelection, norm])

  // "Pointing mode": while typing a formula, if the caret sits right after "=",
  // an operator, "(" or "," then clicking/dragging a cell inserts its A1
  // reference instead of moving the selection.
  const isFormulaRefMode = useCallback(() => {
    if (!editing) return false
    const v = editValue
    if (!v.trimStart().startsWith('=')) return false
    const el = cellInputRef.current
    const caret = el ? (el.selectionStart ?? v.length) : v.length
    const before = v.slice(0, caret).replace(/\s+$/, '')
    if (!before) return false
    return '=+-*/^&(<>,%'.includes(before[before.length - 1])
  }, [editing, editValue])

  const insertRef = useCallback((r: number, c: number) => {
    const el = cellInputRef.current
    const v = editValue
    const caret = el ? (el.selectionStart ?? v.length) : v.length
    const prefix = v.slice(0, caret)
    const suffix = v.slice(caret)
    const ref = `${colLabel(c)}${r + 1}`
    refDragRef.current = { anchorR: r, anchorC: c, prefix, suffix }
    setEditValue(prefix + ref + suffix)
    const pos = (prefix + ref).length
    requestAnimationFrame(() => {
      const e2 = cellInputRef.current
      if (e2) { e2.focus(); try { e2.setSelectionRange(pos, pos) } catch { /* noop */ } }
    })
  }, [editValue])

  // Dragging after an inserted reference turns it into a range (A1:B3).
  const extendRef = useCallback((r: number, c: number) => {
    const d = refDragRef.current
    if (!d) return
    const r1 = Math.min(d.anchorR, r), r2 = Math.max(d.anchorR, r)
    const c1 = Math.min(d.anchorC, c), c2 = Math.max(d.anchorC, c)
    const refStr = r1 === r2 && c1 === c2
      ? `${colLabel(c1)}${r1 + 1}`
      : `${colLabel(c1)}${r1 + 1}:${colLabel(c2)}${r2 + 1}`
    setEditValue(d.prefix + refStr + d.suffix)
    const pos = (d.prefix + refStr).length
    requestAnimationFrame(() => {
      const e2 = cellInputRef.current
      if (e2) { e2.focus(); try { e2.setSelectionRange(pos, pos) } catch { /* noop */ } }
    })
  }, [])

  // Measure the copied ("marching ants") rectangle so the animated outline tracks
  // it through scroll / column resize.
  const measureAnts = useCallback(() => {
    const wrap = wrapRef.current
    if (!wrap || !clip) { setAntsBox(null); return }
    const tl = wrap.querySelector(`[data-rc="${clip.top}-${clip.left}"]`) as HTMLElement | null
    const br = wrap.querySelector(`[data-rc="${clip.bottom}-${clip.right}"]`) as HTMLElement | null
    if (!tl || !br) { setAntsBox(null); return }
    const wr = wrap.getBoundingClientRect()
    const a = tl.getBoundingClientRect()
    const b = br.getBoundingClientRect()
    setAntsBox({ left: a.left - wr.left, top: a.top - wr.top, width: b.right - a.left, height: b.bottom - a.top })
  }, [clip])
  useEffect(() => { measureAnts() }, [measureAnts, colWidths, rowHeights, rowCount, colCount])

  const clearRange = useCallback(() => {
    if (!canEditRef.current) return
    for (let r = norm.top; r <= norm.bottom; r++)
      for (let c = norm.left; c <= norm.right; c++) queuePatch(r, c, '')
  }, [norm, queuePatch])

  const commitEdit = useCallback((value: string, after?: 'down' | 'right' | 'none') => {
    queuePatch(selected.row, selected.col, value)
    setEditing(false)
    if (after === 'down') move(1, 0)
    if (after === 'right') move(0, 1)
    gridRef.current?.focus()
  }, [move, queuePatch, selected.col, selected.row])

  const startEdit = useCallback((seed?: string) => {
    if (!canEditRef.current) return
    const current = cells[cellKey(selected.row, selected.col)] ?? ''
    setEditValue(seed != null ? seed : current)
    setBarMode(false)
    setEditing(true)
  }, [cells, selected.col, selected.row])

  // Leaving edit mode always drops bar mode too.
  useEffect(() => { if (!editing) setBarMode(false) }, [editing])

  // Excel model: a selected cell is a highlighted box (NO caret) — you edit only
  // on double-click / F2 / typing. Keep the grid focused for keyboard + copy when
  // not editing.
  useEffect(() => {
    if (!editing) gridRef.current?.focus()
  }, [selected.row, selected.col, editing])

  // Column / row resize drag (dragging a header's right / bottom edge).
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const cz = resizeRef.current
      if (cz) { setColWidths((prev) => ({ ...prev, [cz.col]: Math.max(44, cz.startW + (e.clientX - cz.startX)) })); return }
      const rz = resizeRowRef.current
      if (rz) setRowHeights((prev) => ({ ...prev, [rz.row]: Math.max(20, rz.startH + (e.clientY - rz.startY)) }))
    }
    const onUp = () => { resizeRef.current = null; resizeRowRef.current = null; document.body.style.cursor = '' }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
  }, [])

  const autofitCol = useCallback((c: number) => {
    let max = colLabel(c).length
    for (let r = 0; r < sizeRef.current.rowCount; r++) {
      const v = cells[cellKey(r, c)] ?? ''
      if (v.length > max) max = v.length
    }
    setColWidths((prev) => ({ ...prev, [c]: Math.min(460, Math.max(60, max * 8 + 24)) }))
  }, [cells])

  // Auto-fit a row back to the default single-line height.
  const autofitRow = useCallback((r: number) => {
    setRowHeights((prev) => { const next = { ...prev }; delete next[r]; return next })
  }, [])

  const selectCol = useCallback((c: number, extend: boolean) => {
    const last = sizeRef.current.rowCount - 1
    if (extend) {
      setRange({ r1: 0, c1: anchorRef.current.col, r2: last, c2: c })
      setSelected({ row: 0, col: c })
    } else {
      anchorRef.current = { row: 0, col: c }
      setSelected({ row: 0, col: c })
      setRange({ r1: 0, c1: c, r2: last, c2: c })
    }
    setEditing(false)
  }, [])
  const selectRow = useCallback((r: number, extend: boolean) => {
    const last = sizeRef.current.colCount - 1
    if (extend) {
      setRange({ r1: anchorRef.current.row, c1: 0, r2: r, c2: last })
      setSelected({ row: r, col: 0 })
    } else {
      anchorRef.current = { row: r, col: 0 }
      setSelected({ row: r, col: 0 })
      setRange({ r1: r, c1: 0, r2: r, c2: last })
    }
    setEditing(false)
  }, [])

  const applyPaste = useCallback(async (text: string) => {
    if (!canEditRef.current) return
    const grid = parseClipboardGrid(text)
    if (!grid.length) return
    // Paste anchored at the top-left of the current selection (Excel-style).
    const anchorRow = Math.min(range.r1, range.r2)
    const anchorCol = Math.min(range.c1, range.c2)
    const pasted = patchesFromPaste(grid, anchorRow, anchorCol, sizeRef.current.rowCount, sizeRef.current.colCount)
    if (pasted.rowCount !== sizeRef.current.rowCount || pasted.colCount !== sizeRef.current.colCount) {
      setRowCount(pasted.rowCount)
      setColCount(pasted.colCount)
      sizeRef.current = { rowCount: pasted.rowCount, colCount: pasted.colCount }
    }
    // If this paste is completing a cut, clear the source cells that the paste
    // didn't overwrite (Excel move semantics).
    const allPatches = [...pasted.patches]
    const cut = cutRef.current
    if (cut) {
      const destKeys = new Set(pasted.patches.map((p) => cellKey(p.row, p.col)))
      for (let r = cut.top; r <= cut.bottom; r++)
        for (let c = cut.left; c <= cut.right; c++) {
          const k = cellKey(r, c)
          if (!destKeys.has(k)) allPatches.push({ row: r, col: c, value: '' })
        }
      cutRef.current = null
    }
    setCells((prev) => {
      const next = { ...prev }
      for (const patch of allPatches) {
        const key = cellKey(patch.row, patch.col)
        if (patch.value) next[key] = patch.value
        else delete next[key]
        pendingRef.current.set(key, patch)
      }
      return next
    })
    setSaveState('unsaved')
    setClip(null) // clear the marching-ants after a paste
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => { flushSave() }, AUTOSAVE_DEBOUNCE_MS)
  }, [flushSave, range.r1, range.r2, range.c1, range.c2])

  // Shift+Arrow extends the selection from the anchor; plain Arrow moves.
  // ── Formatting toolbar state + actions ──────────────────────────────────────
  const selKey = cellKey(selected.row, selected.col)
  const selFmt: CellFormat = formats[selKey] ?? {}
  const barValue = editing ? editValue : (cells[selKey] ?? '')
  const toggleMark = (m: 'b' | 'i' | 'u' | 's') => applyFormat((f) => ({ ...f, [m]: !selFmt[m] }))
  const setAlign = (a: 'left' | 'center' | 'right') => applyFormat((f) => ({ ...f, align: f.align === a ? undefined : a }))
  const setFont = (ff: string) => applyFormat((f) => ({ ...f, ff: ff || undefined }))
  const setSize = (fs: number) => applyFormat((f) => ({ ...f, fs: fs || undefined }))
  const setColor = (color: string) => applyFormat((f) => ({ ...f, color: color || undefined }))
  const setBg = (bg: string) => applyFormat((f) => ({ ...f, bg: bg || undefined }))
  const clearFormatting = () => applyFormat(() => ({}))

  // Handle Ctrl/Cmd+B / I / U from anywhere (grid or while editing a cell).
  const handleFormatShortcut = (e: React.KeyboardEvent): boolean => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || !canEdit) return false
    const k = e.key.toLowerCase()
    if (k === 'b') { e.preventDefault(); toggleMark('b'); return true }
    if (k === 'i') { e.preventDefault(); toggleMark('i'); return true }
    if (k === 'u') { e.preventDefault(); toggleMark('u'); return true }
    return false
  }

  const isNumericCell = (r: number, c: number): boolean => {
    const v = displayMap.get(`${r},${c}`) ?? cellsRef.current[cellKey(r, c)] ?? ''
    const t = v.trim()
    return t !== '' && /^-?\$?[\d,]*\.?\d+%?$/.test(t)
  }

  // AutoSum. With a highlighted range: sum exactly those cells and drop the
  // result in the first blank cell below the selection. With a single cell:
  // sum the contiguous numbers above it (else to its left).
  const autoSum = () => {
    if (!canEdit) return
    if (isMulti) {
      const formula = `=SUM(${colLabel(norm.left)}${norm.top + 1}:${colLabel(norm.right)}${norm.bottom + 1})`
      let targetRow = norm.bottom + 1
      while (targetRow < MAX_ROW_COUNT && (cellsRef.current[cellKey(targetRow, norm.left)] ?? '') !== '') targetRow++
      if (targetRow >= sizeRef.current.rowCount) {
        const n = targetRow + 1
        setRowCount(n)
        sizeRef.current = { ...sizeRef.current, rowCount: n }
      }
      queueCell(targetRow, norm.left, formula, formatsRef.current[cellKey(targetRow, norm.left)] ?? null)
      selectCell(targetRow, norm.left)
      return
    }
    const { row, col } = selected
    let top = row
    while (top - 1 >= 0 && isNumericCell(top - 1, col)) top--
    if (top < row) {
      queueCell(row, col, `=SUM(${colLabel(col)}${top + 1}:${colLabel(col)}${row})`, formatsRef.current[cellKey(row, col)] ?? null)
      return
    }
    let left = col
    while (left - 1 >= 0 && isNumericCell(row, left - 1)) left--
    if (left < col) {
      queueCell(row, col, `=SUM(${colLabel(left)}${row + 1}:${colLabel(col - 1)}${row + 1})`, formatsRef.current[cellKey(row, col)] ?? null)
      return
    }
    selectCell(row, col)
    startEdit('=SUM(')
  }

  // Highlight duplicates: flag every cell in the selection whose (trimmed,
  // case-insensitive) value appears more than once. Click again to clear.
  const highlightDuplicates = () => {
    if (dupCells.size > 0) { setDupCells(new Set()); return }
    const counts = new Map<string, number>()
    const keysByVal = new Map<string, string[]>()
    for (let r = norm.top; r <= norm.bottom; r++)
      for (let c = norm.left; c <= norm.right; c++) {
        const key = cellKey(r, c)
        const shown = displayMap.get(`${r},${c}`) ?? cellsRef.current[key] ?? ''
        const v = shown.trim().toLowerCase()
        if (!v) continue
        counts.set(v, (counts.get(v) ?? 0) + 1)
        const arr = keysByVal.get(v) ?? []
        arr.push(key)
        keysByVal.set(v, arr)
      }
    const dup = new Set<string>()
    for (const [v, n] of counts) if (n >= 2) for (const k of keysByVal.get(v)!) dup.add(k)
    if (!dup.size) { toast('No duplicate values in the selection'); return }
    setDupCells(dup)
    toast.success(`${dup.size} duplicate cell${dup.size === 1 ? '' : 's'} highlighted`)
  }

  const arrow = (e: React.KeyboardEvent, dr: number, dc: number) => {
    e.preventDefault()
    if (e.shiftKey) {
      const row = Math.min(sizeRef.current.rowCount - 1, Math.max(0, selected.row + dr))
      const col = Math.min(sizeRef.current.colCount - 1, Math.max(0, selected.col + dc))
      extendTo(row, col)
    } else move(dr, dc)
  }

  const onGridKeyDown = (e: React.KeyboardEvent) => {
    if (editing) return
    if (e.key === 'Escape') { e.preventDefault(); setClip(null); if (dupCells.size) setDupCells(new Set()); return }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'C')) { e.preventDefault(); copySelection(); return }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'x' || e.key === 'X') && canEdit) { e.preventDefault(); cutSelection(); return }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault(); anchorRef.current = { row: 0, col: 0 }
      setRange({ r1: 0, c1: 0, r2: sizeRef.current.rowCount - 1, c2: sizeRef.current.colCount - 1 }); return
    }
    if (handleFormatShortcut(e)) return
    if (e.key === 'ArrowUp') arrow(e, -1, 0)
    else if (e.key === 'ArrowDown') arrow(e, 1, 0)
    else if (e.key === 'ArrowLeft') arrow(e, 0, -1)
    else if (e.key === 'ArrowRight') arrow(e, 0, 1)
    else if (e.key === 'Tab') { e.preventDefault(); move(0, e.shiftKey ? -1 : 1) }
    else if (e.key === 'Enter') { e.preventDefault(); move(1, 0) }
    else if (e.key === 'F2') { e.preventDefault(); startEdit() }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && canEdit) {
      e.preventDefault()
      if (isMulti) clearRange(); else queuePatch(selected.row, selected.col, '')
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && canEdit) {
      e.preventDefault()
      selectCell(selected.row, selected.col)
      startEdit(e.key)
    }
  }

  const onPaste = (e: React.ClipboardEvent) => {
    if (!canEdit) return
    const text = e.clipboardData.getData('text/plain')
    if (!text) return
    e.preventDefault()
    applyPaste(text)
  }

  async function rename() {
    const next = nameDraft.trim()
    if (!next || next === name || !canEdit) {
      setNameDraft(name)
      return
    }
    const res = await fetch(`/api/active-sheets/${sheetId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: next }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not rename')
      setNameDraft(name)
      return
    }
    setName(data.name)
    versionRef.current = data.version ?? versionRef.current
  }

  async function changeStructure(action: 'insert-row' | 'delete-row' | 'insert-col' | 'delete-col') {
    if (!canEdit) return
    await flushSave()
    const index = action.endsWith('row') ? selected.row : selected.col
    const res = await fetch(`/api/active-sheets/${sheetId}/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, index }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not update the grid')
      return
    }
    versionRef.current = data.version
    setRowCount(data.rowCount)
    setColCount(data.colCount)
    setCells(cellsToMap(data.cells ?? []))
    setFormats(formatsFromCells(data.cells ?? []))
    setSelected((prev) => ({
      row: Math.min(prev.row, data.rowCount - 1),
      col: Math.min(prev.col, data.colCount - 1),
    }))
  }

  async function addRow() {
    if (!canEdit) return
    await flushSave()
    const res = await fetch(`/api/active-sheets/${sheetId}/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'insert-row', index: rowCount }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(data.error || 'Could not add row'); return }
    versionRef.current = data.version
    setRowCount(data.rowCount)
    setCells(cellsToMap(data.cells ?? []))
    setFormats(formatsFromCells(data.cells ?? []))
  }

  async function addCol() {
    if (!canEdit) return
    await flushSave()
    const res = await fetch(`/api/active-sheets/${sheetId}/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'insert-col', index: colCount }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(data.error || 'Could not add column'); return }
    versionRef.current = data.version
    setColCount(data.colCount)
    setCells(cellsToMap(data.cells ?? []))
    setFormats(formatsFromCells(data.cells ?? []))
  }

  function exportGrid(kind: 'csv' | 'xlsx') {
    const aoa: string[][] = []
    for (let r = 0; r < rowCount; r++) {
      const row: string[] = []
      for (let c = 0; c < colCount; c++) row.push(displayMap.get(`${r},${c}`) ?? cells[cellKey(r, c)] ?? '')
      aoa.push(row)
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
    const safe = name.replace(/[^\w\- ]+/g, '').trim() || 'activesheet'
    XLSX.writeFile(wb, `${safe}.${kind}`)
  }

  async function importFile(file: File) {
    if (!canEdit) return
    try {
      const buf = await file.arrayBuffer()
      const wb = XLSX.read(buf, { type: 'array' })
      const sheet = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, { header: 1, raw: false }) as unknown[][]
      if (!window.confirm('Import replaces the current sheet contents. Continue?')) return
      await flushSave()
      const res = await fetch(`/api/active-sheets/${sheetId}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Import failed')
      versionRef.current = data.version
      setRowCount(data.rowCount)
      setColCount(data.colCount)
      setCells(cellsToMap(data.cells ?? []))
      setFormats(formatsFromCells(data.cells ?? []))
      toast.success('Imported')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed')
    }
  }

  async function openShare() {
    setShareOpen(true)
    setShareLoading(true)
    // Load the team list and current shares independently: a failure in one must
    // not blank out the other (the old Promise.all silently wiped the team list).
    let nextTeam: TeamUser[] = team
    try {
      const usersRes = await fetch('/api/active-sheets/users', { cache: 'no-store' })
      if (!usersRes.ok) throw new Error(`users ${usersRes.status}`)
      const usersData = await usersRes.json()
      nextTeam = Array.isArray(usersData.users) ? usersData.users : []
      setTeam(nextTeam)
    } catch (err) {
      toast.error(`Could not load teammates${err instanceof Error ? ` (${err.message})` : ''}`)
    }

    let nextShares: ShareRow[] = shares
    try {
      const sharesRes = await fetch(`/api/active-sheets/${sheetId}/shares`, { cache: 'no-store' })
      if (sharesRes.ok) {
        const sharesData = await sharesRes.json()
        nextShares = Array.isArray(sharesData.shares) ? sharesData.shares : []
        setShares(nextShares)
      }
    } catch {
      /* keep whatever shares we already have */
    }

    const draft: Record<string, 'VIEW' | 'EDIT' | ''> = {}
    for (const u of nextTeam) draft[u.id] = ''
    for (const s of nextShares) draft[s.userId] = s.permission
    setShareDraft(draft)
    setShareLoading(false)
  }

  async function saveShares() {
    const next = Object.entries(shareDraft)
      .filter(([, permission]) => permission === 'VIEW' || permission === 'EDIT')
      .map(([userId, permission]) => ({ userId, permission }))
    const res = await fetch(`/api/active-sheets/${sheetId}/shares`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shares: next }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not update sharing')
      return
    }
    setShares(data.shares ?? [])
    setShareOpen(false)
    toast.success('Sharing updated')
  }

  async function deleteSheet() {
    if (!canManage) return
    if (!window.confirm(`Delete “${name}”? This cannot be undone.`)) return
    const res = await fetch(`/api/active-sheets/${sheetId}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not delete')
      return
    }
    router.push('/active-sheets')
  }

  const saveLabel = useMemo(() => {
    if (saveState === 'saving') return 'Saving…'
    if (saveState === 'unsaved') return 'Unsaved changes'
    if (saveState === 'error') return 'Save failed'
    return 'Saved'
  }, [saveState])

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 text-gray-500 py-20">
        <Loader2 className="h-5 w-5 animate-spin" /> Opening sheet…
      </div>
    )
  }

  if (setupRequired) {
    return (
      <div className="p-6 max-w-xl mx-auto">
        <div className="card p-4 text-sm text-amber-900 bg-amber-50 border-amber-200">
          ActiveSheets tables are not on this database yet. Apply the SQL migration and reload.
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-6 max-w-xl mx-auto space-y-3">
        <div className="card p-4 text-sm text-red-800 bg-red-50 border-red-200">{error}</div>
        <Link href="/active-sheets" className="btn-ghost">Back to ActiveSheets</Link>
      </div>
    )
  }

  return (
    <div className="flex flex-col min-h-[70vh]" style={{ height: 'calc(100dvh - 7.5rem)' }}>
      <div className="border-b border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-950 px-3 sm:px-4 py-2 flex flex-wrap items-center gap-2">
        <Link
          href="/active-sheets"
          className="btn-ghost !px-2 !py-1.5"
          title="Back"
          onMouseDown={(e) => e.preventDefault()}
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <input
          className="input !py-1.5 max-w-xs font-medium"
          value={nameDraft}
          disabled={!canEdit}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
        <span className={clsx(
          'text-xs font-medium px-2 py-1 rounded-full',
          saveState === 'saved' && 'bg-emerald-50 text-emerald-700',
          saveState === 'saving' && 'bg-blue-50 text-blue-700',
          saveState === 'unsaved' && 'bg-amber-50 text-amber-800',
          saveState === 'error' && 'bg-red-50 text-red-700',
        )}>
          {saveLabel}
        </span>
        <span className="text-xs text-gray-500 hidden sm:inline">
          {access === 'OWNER' ? 'Owner' : access === 'EDIT' ? 'Can edit' : 'View only'}
          {ownerName ? ` · ${ownerName}` : ''}
        </span>
        <div className="flex items-center gap-1 text-xs text-gray-500 ml-auto">
          <Users className="h-3.5 w-3.5" />
          {viewers.length === 0 ? 'Only you here' : `Also here: ${viewers.map((v) => v.name).join(', ')}`}
        </div>
      </div>

      <div
        className="border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-900/40 px-3 sm:px-4 py-2 flex flex-wrap items-center gap-2"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button, a, input, select, label')) e.preventDefault()
        }}
      >
        {canEdit && (
          <>
            <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={addRow}><Plus className="h-3.5 w-3.5" /> Row</button>
            <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={addCol}><Plus className="h-3.5 w-3.5" /> Column</button>
            <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => changeStructure('insert-row')}>Insert row</button>
            <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => changeStructure('delete-row')}>Delete row</button>
            <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => changeStructure('insert-col')}>Insert col</button>
            <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => changeStructure('delete-col')}>Delete col</button>
            <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => fileRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" /> Import
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) importFile(file)
                e.target.value = ''
              }}
            />
          </>
        )}
        <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => exportGrid('csv')}>
          <Download className="h-3.5 w-3.5" /> CSV
        </button>
        <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={() => exportGrid('xlsx')}>
          <Download className="h-3.5 w-3.5" /> XLSX
        </button>
        {canManage && (
          <button type="button" className="btn-ghost !py-1 !px-2 text-xs" onClick={openShare}>
            <Share2 className="h-3.5 w-3.5" /> Share
          </button>
        )}
        {canManage && (
          <button type="button" className="btn-ghost !py-1 !px-2 text-xs text-red-600" onClick={deleteSheet}>
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
        )}
        <span className="text-[11px] text-gray-400 ml-auto hidden md:inline">
          Arrows, Tab, Enter · =SUM(A1:A5) formulas · click a cell to reference it · ⌘/Ctrl+X cut · ⌘/Ctrl+C copy
        </span>
      </div>

      {canEdit && (
        <div className="border-b border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-950 px-3 sm:px-4 py-1.5 flex items-center gap-1 overflow-x-auto">
          {/* Selection lives in React state, so toolbar focus changes don't lose it. */}
          <select
            className="input !py-1 !px-1.5 text-xs !w-auto"
            title="Font"
            value={selFmt.ff ?? ''}
            onChange={(e) => setFont(e.target.value)}
            style={{ fontFamily: selFmt.ff ? FONTS[selFmt.ff] : undefined }}
          >
            {FONT_OPTIONS.map(([k, label]) => (
              <option key={k} value={k} style={{ fontFamily: k ? FONTS[k] : undefined }}>{label}</option>
            ))}
          </select>
          <select
            className="input !py-1 !px-1.5 text-xs !w-auto"
            title="Font size"
            value={selFmt.fs ?? 14}
            onChange={(e) => setSize(Number(e.target.value))}
          >
            {FONT_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <div className="w-px h-5 bg-gray-200 dark:bg-gray-700 mx-0.5" />
          <FmtBtn active={!!selFmt.b} onClick={() => toggleMark('b')} title="Bold (⌘/Ctrl+B)"><Bold className="h-3.5 w-3.5" /></FmtBtn>
          <FmtBtn active={!!selFmt.i} onClick={() => toggleMark('i')} title="Italic (⌘/Ctrl+I)"><Italic className="h-3.5 w-3.5" /></FmtBtn>
          <FmtBtn active={!!selFmt.u} onClick={() => toggleMark('u')} title="Underline (⌘/Ctrl+U)"><Underline className="h-3.5 w-3.5" /></FmtBtn>
          <FmtBtn active={!!selFmt.s} onClick={() => toggleMark('s')} title="Strikethrough"><Strikethrough className="h-3.5 w-3.5" /></FmtBtn>
          <div className="w-px h-5 bg-gray-200 dark:bg-gray-700 mx-0.5" />
          <label className="btn-ghost !py-1 !px-1.5 cursor-pointer relative" title="Text color">
            <Baseline className="h-3.5 w-3.5" style={{ color: selFmt.color }} />
            <input type="color" className="absolute inset-0 opacity-0 cursor-pointer" value={selFmt.color ?? '#000000'} onChange={(e) => setColor(e.target.value)} />
          </label>
          <label className="btn-ghost !py-1 !px-1.5 cursor-pointer relative" title="Fill color">
            <PaintBucket className="h-3.5 w-3.5" style={{ color: selFmt.bg }} />
            <input type="color" className="absolute inset-0 opacity-0 cursor-pointer" value={selFmt.bg ?? '#ffffff'} onChange={(e) => setBg(e.target.value)} />
          </label>
          <button type="button" className="btn-ghost !py-1 !px-1 text-[10px] text-gray-500" title="No fill" onClick={() => setBg('')}>none</button>
          <div className="w-px h-5 bg-gray-200 dark:bg-gray-700 mx-0.5" />
          <FmtBtn active={selFmt.align === 'left' || !selFmt.align} onClick={() => setAlign('left')} title="Align left"><AlignLeft className="h-3.5 w-3.5" /></FmtBtn>
          <FmtBtn active={selFmt.align === 'center'} onClick={() => setAlign('center')} title="Align center"><AlignCenter className="h-3.5 w-3.5" /></FmtBtn>
          <FmtBtn active={selFmt.align === 'right'} onClick={() => setAlign('right')} title="Align right"><AlignRight className="h-3.5 w-3.5" /></FmtBtn>
          <div className="w-px h-5 bg-gray-200 dark:bg-gray-700 mx-0.5" />
          <button type="button" className="btn-ghost !py-1 !px-2 text-xs font-semibold" title="AutoSum" onClick={autoSum}>
            <Sigma className="h-3.5 w-3.5" /> Sum
          </button>
          <button
            type="button"
            className={clsx('btn-ghost !py-1 !px-2 text-xs font-semibold', dupCells.size > 0 && '!bg-rose-100 !text-rose-700')}
            title="Highlight duplicate values in the selection (click again to clear)"
            onClick={highlightDuplicates}
          >
            <CopyCheck className="h-3.5 w-3.5" /> Duplicates
          </button>
          <button type="button" className="btn-ghost !py-1 !px-1.5" title="Clear formatting" onClick={clearFormatting}>
            <Eraser className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="border-b border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-950 px-2 sm:px-3 py-1 flex items-center gap-2">
        <div className="w-16 shrink-0 text-xs font-semibold text-gray-600 dark:text-gray-300 text-center border border-gray-200 dark:border-gray-700 rounded px-1 py-1 select-none">
          {colLabel(selected.col)}{selected.row + 1}
        </div>
        <span className="shrink-0 text-gray-400 text-sm italic font-serif select-none pr-1 border-r border-gray-200 dark:border-gray-700">fx</span>
        <input
          className="flex-1 min-w-0 bg-transparent text-sm font-mono px-1 py-1 outline-none disabled:text-gray-500"
          placeholder={canEdit ? 'Enter a value or =formula' : ''}
          disabled={!canEdit}
          value={barValue}
          onChange={(e) => { if (!editing) setEditing(true); setBarMode(true); setEditValue(e.target.value) }}
          onFocus={() => { if (canEdit) setBarMode(true) }}
          onBlur={() => { if (editing && barMode) commitEdit(editValue, 'none') }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); commitEdit(editing ? editValue : barValue, 'down') }
            else if (e.key === 'Escape') { e.preventDefault(); setEditValue(cells[selKey] ?? ''); setEditing(false) }
          }}
        />
      </div>

      <div
        ref={gridRef}
        tabIndex={0}
        onKeyDown={onGridKeyDown}
        onPaste={onPaste}
        onScroll={measureAnts}
        onCopy={(e) => { if (isMulti) { e.preventDefault(); copySelection() } }}
        className="flex-1 overflow-auto outline-none bg-white dark:bg-gray-950 select-none"
      >
        <style>{`@keyframes olmAnts{to{background-position:20px 0,-20px 100%,0 -20px,100% 20px}}`}</style>
        <div ref={wrapRef} className="relative w-max min-w-full">
        <table className="border-collapse text-sm table-fixed w-max">
          <colgroup>
            <col style={{ width: 48 }} />
            {Array.from({ length: colCount }, (_, c) => <col key={c} style={{ width: colW(c) }} />)}
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr>
              <th
                onMouseDown={(e) => {
                  e.preventDefault()
                  anchorRef.current = { row: 0, col: 0 }
                  setSelected({ row: 0, col: 0 })
                  setRange({ r1: 0, c1: 0, r2: sizeRef.current.rowCount - 1, c2: sizeRef.current.colCount - 1 })
                  setEditing(false)
                  gridRef.current?.focus()
                }}
                title="Select all"
                className="sticky left-0 z-20 bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-800 text-[11px] text-gray-400 font-medium cursor-pointer hover:bg-gray-200 dark:hover:bg-gray-800"
              />
              {Array.from({ length: colCount }, (_, c) => {
                const colSel = norm.left <= c && c <= norm.right
                return (
                  <th
                    key={c}
                    onMouseDown={(e) => { e.preventDefault(); selectCol(c, e.shiftKey) }}
                    title="Click to select column · drag edge to resize · double-click edge to auto-fit"
                    className={clsx(
                      'relative bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-800 px-2 py-1 text-[11px] font-semibold text-gray-500 cursor-pointer',
                      colSel && 'bg-amazon-blue/20 dark:bg-amazon-blue/30 text-amazon-blue',
                    )}
                  >
                    {colLabel(c)}
                    <span
                      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); resizeRef.current = { col: c, startX: e.clientX, startW: colW(c) }; document.body.style.cursor = 'col-resize' }}
                      onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); autofitCol(c) }}
                      className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-amazon-blue/50"
                    />
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rowCount }, (_, r) => {
              const rowSel = norm.top <= r && r <= norm.bottom
              return (
              <tr key={r} className={r === 0 ? 'bg-slate-50 dark:bg-gray-900/50' : ''}>
                <th
                  onMouseDown={(e) => { e.preventDefault(); selectRow(r, e.shiftKey) }}
                  title="Click to select row · drag bottom edge to resize · double-click edge to auto-fit"
                  style={{ height: rowH(r) }}
                  className={clsx(
                    'relative sticky left-0 z-10 bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-800 text-[11px] text-gray-400 font-medium cursor-pointer',
                    rowSel && 'bg-amazon-blue/20 dark:bg-amazon-blue/30 text-amazon-blue',
                  )}
                >
                  {r + 1}
                  <span
                    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); resizeRowRef.current = { row: r, startY: e.clientY, startH: rowH(r) }; document.body.style.cursor = 'row-resize' }}
                    onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); autofitRow(r) }}
                    className="absolute left-0 bottom-0 w-full h-1.5 cursor-row-resize hover:bg-amazon-blue/50"
                  />
                </th>
                {Array.from({ length: colCount }, (_, c) => {
                  const key = cellKey(r, c)
                  const isSel = selected.row === r && selected.col === c
                  const inRange = r >= norm.top && r <= norm.bottom && c >= norm.left && c <= norm.right
                  const value = cells[key] ?? ''
                  const shown = displayMap.get(`${r},${c}`) ?? value
                  const fmt = formats[key]
                  const isErrCell = shown.startsWith('#') && value.startsWith('=')
                  const refColor = refCellColors.get(key)
                  const isDup = dupCells.has(key)
                  const textStyle: CSSProperties = {
                    ...cellTextStyle(fmt),
                    justifyContent: fmt?.align === 'center' ? 'center' : fmt?.align === 'right' ? 'flex-end' : 'flex-start',
                  }
                  if (isDup && !isErrCell && !fmt?.color) textStyle.color = '#9f1239'
                  if (isErrCell) textStyle.color = '#dc2626'
                  const tdStyle: CSSProperties = { height: rowH(r) }
                  if (fmt?.bg) tdStyle.backgroundColor = fmt.bg
                  if (isDup) tdStyle.backgroundColor = '#ffd7de'
                  if (refColor) {
                    tdStyle.backgroundColor = hexA(refColor, 0.12)
                    tdStyle.boxShadow = `inset 0 0 0 2px ${refColor}`
                    tdStyle.zIndex = 2
                  }
                  return (
                    <td
                      key={c}
                      data-rc={`${r}-${c}`}
                      style={tdStyle}
                      className={clsx(
                        'border border-gray-200 dark:border-gray-800 px-0 py-0 relative align-middle',
                        inRange && isMulti && !isSel && 'bg-amazon-blue/10 dark:bg-amazon-blue/20',
                        isSel && 'ring-2 ring-inset ring-amazon-blue z-[1]',
                        r === 0 && 'font-semibold',
                      )}
                      onMouseDown={(e) => {
                        // Pointing mode: insert this cell's reference into the
                        // formula being typed instead of moving the selection.
                        if (editing && canEdit && isFormulaRefMode()) {
                          e.preventDefault()
                          insertRef(r, c)
                          return
                        }
                        e.preventDefault()
                        if (editing && (selected.row !== r || selected.col !== c)) {
                          commitEdit(editValue, 'none')
                        }
                        if (e.shiftKey) {
                          extendTo(r, c)
                        } else {
                          selectCell(r, c)
                          draggingRef.current = true
                          anchorRef.current = { row: r, col: c }
                        }
                        setEditing(false)
                        gridRef.current?.focus()
                      }}
                      onMouseEnter={() => {
                        if (refDragRef.current) { extendRef(r, c); return }
                        if (draggingRef.current && (anchorRef.current.row !== r || anchorRef.current.col !== c || isMulti)) {
                          extendTo(r, c)
                        }
                      }}
                      onDoubleClick={() => { selectCell(r, c); startEdit() }}
                    >
                      {isSel && canEdit && editing ? (
                        <input
                          ref={cellInputRef}
                          autoFocus={!barMode}
                          className="w-full h-full min-h-[30px] px-2 text-sm outline-none bg-white dark:bg-gray-950"
                          style={{ ...cellTextStyle(fmt), textAlign: fmt?.align ?? 'left' }}
                          value={editing ? editValue : value}
                          onChange={(e) => { setEditing(true); setEditValue(e.target.value) }}
                          onBlur={() => commitEdit(editing ? editValue : value, 'none')}
                          onPaste={(e) => {
                            const text = e.clipboardData.getData('text/plain')
                            if (text.includes('\n') || text.includes('\t')) {
                              e.preventDefault()
                              applyPaste(text)
                            }
                          }}
                          onKeyDown={(e) => {
                            const el = e.currentTarget
                            if (handleFormatShortcut(e)) return
                            const extendArrow = (dr: number, dc: number) => {
                              e.preventDefault(); e.stopPropagation()
                              commitEdit(editing ? editValue : value, 'none')
                              const row = Math.min(sizeRef.current.rowCount - 1, Math.max(0, selected.row + dr))
                              const col = Math.min(sizeRef.current.colCount - 1, Math.max(0, selected.col + dc))
                              extendTo(row, col); gridRef.current?.focus()
                            }
                            if ((e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'C')) {
                              if ((el.selectionStart ?? 0) === (el.selectionEnd ?? 0)) { e.preventDefault(); copySelection() }
                            } else if (e.key === 'Enter') {
                              e.preventDefault(); e.stopPropagation()
                              commitEdit(editing ? editValue : value, 'down')
                            } else if (e.key === 'Tab') {
                              e.preventDefault(); e.stopPropagation()
                              commitEdit(editing ? editValue : value, e.shiftKey ? 'none' : 'right')
                              if (e.shiftKey) move(0, -1)
                            } else if (e.key === 'Escape') {
                              e.preventDefault(); setEditValue(value); setEditing(false)
                            } else if (e.key === 'ArrowUp') {
                              if (e.shiftKey) extendArrow(-1, 0)
                              else { e.preventDefault(); commitEdit(editing ? editValue : value, 'none'); move(-1, 0) }
                            } else if (e.key === 'ArrowDown') {
                              if (e.shiftKey) extendArrow(1, 0)
                              else { e.preventDefault(); commitEdit(editing ? editValue : value, 'none'); move(1, 0) }
                            } else if (e.key === 'ArrowLeft' && (e.shiftKey || (el.selectionStart ?? 0) === 0)) {
                              if (e.shiftKey) extendArrow(0, -1)
                              else { e.preventDefault(); commitEdit(editing ? editValue : value, 'none'); move(0, -1) }
                            } else if (e.key === 'ArrowRight' && (e.shiftKey || (el.selectionStart ?? 0) === el.value.length)) {
                              if (e.shiftKey) extendArrow(0, 1)
                              else { e.preventDefault(); commitEdit(editing ? editValue : value, 'none'); move(0, 1) }
                            }
                          }}
                        />
                      ) : (
                        <div
                          className="px-2 h-full flex items-center truncate"
                          style={textStyle}
                          title={value.startsWith('=') ? value : undefined}
                        >
                          {shown}
                        </div>
                      )}
                    </td>
                  )
                })}
              </tr>
              )
            })}
          </tbody>
        </table>
        {antsBox && (
          <div
            className="pointer-events-none absolute z-20"
            style={{
              left: antsBox.left - 1, top: antsBox.top - 1, width: antsBox.width + 2, height: antsBox.height + 2,
              backgroundImage: 'repeating-linear-gradient(90deg,#1554d1 0 10px,#fff 10px 20px),repeating-linear-gradient(90deg,#1554d1 0 10px,#fff 10px 20px),repeating-linear-gradient(0deg,#1554d1 0 10px,#fff 10px 20px),repeating-linear-gradient(0deg,#1554d1 0 10px,#fff 10px 20px)',
              backgroundSize: '20px 3px,20px 3px,3px 20px,3px 20px',
              backgroundPosition: '0 0,0 100%,0 0,100% 0',
              backgroundRepeat: 'repeat-x,repeat-x,repeat-y,repeat-y',
              animation: 'olmAnts 0.4s linear infinite',
              filter: 'drop-shadow(0 0 1.5px rgba(0,0,0,0.45))',
            }}
          />
        )}
        </div>
      </div>

      {shareOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => setShareOpen(false)}
          onKeyDown={(e) => { if (e.key === 'Escape') setShareOpen(false) }}
        >
          <div className="card w-full max-w-lg p-5 max-h-[80vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-semibold mb-1">Share “{name}”</h2>
            <p className="text-sm text-gray-500 mb-4">Only the owner can change sharing. Teammates need view or edit access.</p>
            <div className="space-y-2">
              {team.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-3 border border-gray-100 rounded-lg px-3 py-2">
                  <div>
                    <div className="text-sm font-medium">{u.name}</div>
                    <div className="text-xs text-gray-500">{u.email}</div>
                  </div>
                  <select
                    className="input !w-32 !py-1"
                    value={shareDraft[u.id] ?? ''}
                    onChange={(e) => setShareDraft((prev) => ({ ...prev, [u.id]: e.target.value as 'VIEW' | 'EDIT' | '' }))}
                  >
                    <option value="">No access</option>
                    <option value="VIEW">View</option>
                    <option value="EDIT">Edit</option>
                  </select>
                </div>
              ))}
              {shareLoading && (
                <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading teammates…</p>
              )}
              {!shareLoading && team.length === 0 && <p className="text-sm text-gray-500">No other team members found.</p>}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" className="btn-ghost" onClick={() => setShareOpen(false)}>Cancel</button>
              <button type="button" className="btn-primary" onClick={saveShares}>Save sharing</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function flattenSnapshot(
  remote: Array<{ row: number; col: number; value: string }>,
  rowCount: number,
  colCount: number,
  local: Record<string, string>,
): Array<{ row: number; col: number; value: string }> {
  const remoteMap = new Map(remote.map((c) => [cellKey(c.row, c.col), c.value]))
  const keys = Array.from(new Set([...Object.keys(local), ...Array.from(remoteMap.keys())]))
  const out: Array<{ row: number; col: number; value: string }> = []
  for (const key of keys) {
    const [rs, cs] = key.split(':')
    const row = Number(rs)
    const col = Number(cs)
    if (row >= rowCount || col >= colCount) continue
    out.push({ row, col, value: remoteMap.get(key) ?? '' })
  }
  return out
}
