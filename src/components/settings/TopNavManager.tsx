'use client'
/**
 * Settings → Top Nav Management.
 *
 * Shows the TopNav as a tree (Top Nav → desktop rows → buttons → dropdown
 * items) and lets admins rearrange it with native HTML5 drag-and-drop:
 *   - reorder top-level buttons within a row or move them between rows;
 *   - move dropdown items between dropdowns, or out to the top level;
 *   - drop a top-level link into a dropdown;
 *   - create / rename / delete dropdowns.
 * Changes are local until Save. Reset removes the saved override so the nav
 * falls back to the code default (@/lib/nav/navDefinition).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  ChevronDown, GripVertical, Pencil, Plus, RotateCcw, Save, Trash2, X, Check, Lock, Loader2, Undo2,
  ArrowLeft, ArrowRight, Navigation,
} from 'lucide-react'
import { clsx } from 'clsx'
import { useAuth } from '@/context/AuthContext'
import {
  CUSTOM_GROUP_ICON, isNavGroup, type NavAccess, type NavGroup, type NavLeaf, type NavTopItem,
} from '@/lib/nav/navDefinition'
import {
  layoutFromRows, newCustomGroupId, parseNavLayout, resolveNavLayout, sameNavStructure,
} from '@/lib/nav/navLayout'
import { broadcastNavLayout } from '@/lib/nav/useNavLayout'

// ─── Tree helpers ─────────────────────────────────────────────────────────────

type Rows = NavTopItem[][]
type DropTarget =
  | { kind: 'row'; row: number; index: number }
  | { kind: 'group'; groupId: string; index: number }

const itemId = (i: NavTopItem) => (isNavGroup(i) ? i.id : i.href)

function cloneRows(rows: Rows): Rows {
  return rows.map(r => r.map(i => (isNavGroup(i) ? { ...i, children: [...i.children] } : i)))
}

type Location =
  | { kind: 'row'; row: number; index: number }
  | { kind: 'group'; groupId: string; row: number; groupIndex: number; index: number }

function locate(rows: Rows, id: string): Location | null {
  for (let r = 0; r < rows.length; r++) {
    for (let i = 0; i < rows[r].length; i++) {
      const item = rows[r][i]
      if (itemId(item) === id) return { kind: 'row', row: r, index: i }
      if (isNavGroup(item)) {
        const c = item.children.findIndex(ch => ch.href === id)
        if (c !== -1) return { kind: 'group', groupId: item.id, row: r, groupIndex: i, index: c }
      }
    }
  }
  return null
}

function findGroup(rows: Rows, groupId: string): NavGroup | undefined {
  for (const r of rows) for (const i of r) if (isNavGroup(i) && i.id === groupId) return i
  return undefined
}

/** Moves item `id` to `target`. Returns the original rows if the move is invalid. */
function moveItem(rows: Rows, id: string, target: DropTarget): Rows {
  const from = locate(rows, id)
  if (!from) return rows
  const next = cloneRows(rows)
  let moving: NavTopItem
  if (from.kind === 'row') {
    moving = next[from.row][from.index]
    if (isNavGroup(moving) && target.kind === 'group') return rows // no nested dropdowns
    next[from.row].splice(from.index, 1)
  } else {
    const g = next[from.row][from.groupIndex] as NavGroup
    moving = g.children[from.index]
    g.children.splice(from.index, 1)
  }

  let index = target.index
  if (target.kind === 'row') {
    if (from.kind === 'row' && from.row === target.row && from.index < index) index--
    next[target.row].splice(Math.max(0, Math.min(index, next[target.row].length)), 0, moving)
  } else {
    const g = findGroup(next, target.groupId)
    if (!g) return rows
    if (from.kind === 'group' && from.groupId === target.groupId && from.index < index) index--
    g.children.splice(Math.max(0, Math.min(index, g.children.length)), 0, moving as NavLeaf)
  }
  return next
}

const ACCESS_LABEL: Record<NavAccess, string> = {
  oli: 'OLI access only',
  mail: 'Mail access only',
  admin: 'Admins only',
  notEmployee: 'Hidden from employees',
}

const ROW_LABELS = ['Row 1 — top bar', 'Row 2 — bottom bar']

function AccessTag({ rule }: { rule?: NavAccess }) {
  if (!rule) return null
  return (
    <span title={ACCESS_LABEL[rule]} className="inline-flex items-center gap-0.5 text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-1">
      <Lock size={9} />{ACCESS_LABEL[rule]}
    </span>
  )
}


// ─── Component ────────────────────────────────────────────────────────────────

export default function TopNavManager() {
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN'

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [hasOverride, setHasOverride] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [baseline, setBaseline] = useState<Rows>(() => resolveNavLayout(null))
  const [rows, setRows] = useState<Rows>(() => resolveNavLayout(null))

  const [dragId, setDragId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editingGroup, setEditingGroup] = useState<{ id: string; label: string } | null>(null)
  const [newGroupRow, setNewGroupRow] = useState<number | null>(null)
  const [newGroupLabel, setNewGroupLabel] = useState('')

  const dirty = useMemo(() => !sameNavStructure(rows, baseline), [rows, baseline])
  const dragIsGroup = useMemo(() => {
    if (!dragId) return false
    const loc = locate(rows, dragId)
    return loc?.kind === 'row' && isNavGroup(rows[loc.row][loc.index])
  }, [dragId, rows])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/nav-layout')
      const data = res.ok ? await res.json() : null
      const layout = parseNavLayout(data?.layout)
      const resolved = resolveNavLayout(layout)
      setHasOverride(!!layout)
      setUpdatedAt(layout ? data?.updatedAt ?? null : null)
      setBaseline(resolved)
      setRows(cloneRows(resolved))
    } catch {
      toast.error('Failed to load nav layout')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  // ── Actions ────────────────────────────────────────────────────────────────

  async function handleSave() {
    setSaving(true)
    try {
      const res = await fetch('/api/nav-layout', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layout: layoutFromRows(rows) }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) throw new Error(data?.error ?? 'Save failed')
      const layout = parseNavLayout(data?.layout)
      const resolved = resolveNavLayout(layout)
      setBaseline(resolved)
      setRows(cloneRows(resolved))
      setHasOverride(!!layout)
      setUpdatedAt(data?.updatedAt ?? null)
      broadcastNavLayout(layout)
      toast.success('Top nav saved')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  async function handleReset() {
    if (!confirm('Reset the top nav to the default layout? This removes the saved arrangement for everyone.')) return
    setSaving(true)
    try {
      const res = await fetch('/api/nav-layout', { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        throw new Error(data?.error ?? 'Reset failed')
      }
      const def = resolveNavLayout(null)
      setBaseline(def)
      setRows(cloneRows(def))
      setHasOverride(false)
      setUpdatedAt(null)
      setSelectedId(null)
      broadcastNavLayout(null)
      toast.success('Top nav reset to default')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Reset failed')
    } finally {
      setSaving(false)
    }
  }

  function handleCancel() {
    setRows(cloneRows(baseline))
    setSelectedId(null)
    setEditingGroup(null)
  }

  function addGroup(row: number) {
    const label = newGroupLabel.trim()
    if (!label) return
    const id = newCustomGroupId()
    setRows(prev => {
      const next = cloneRows(prev)
      next[row].push({ group: true, id, label, icon: CUSTOM_GROUP_ICON, children: [] })
      return next
    })
    setNewGroupRow(null)
    setNewGroupLabel('')
    setSelectedId(id)
  }

  function renameGroup(id: string, label: string) {
    const clean = label.trim().slice(0, 60)
    if (!clean) return
    setRows(prev => cloneRows(prev).map(r => r.map(i => (isNavGroup(i) && i.id === id ? { ...i, label: clean } : i))))
    setEditingGroup(null)
  }

  function deleteGroup(g: NavGroup) {
    if (g.children.length > 0 &&
      !confirm(`Delete the "${g.label}" dropdown? Its ${g.children.length} item(s) will become top-level buttons in its place.`)) return
    setRows(prev => cloneRows(prev).map(r => r.flatMap(i => (isNavGroup(i) && i.id === g.id ? i.children : [i]))))
    if (selectedId === g.id) setSelectedId(null)
  }

  // ── Selection-based (keyboard/click) moves ─────────────────────────────────

  const selectedLoc = selectedId ? locate(rows, selectedId) : null
  const selectedIsGroup = selectedLoc?.kind === 'row' && isNavGroup(rows[selectedLoc.row][selectedLoc.index])

  function nudge(delta: -1 | 1) {
    if (!selectedId || !selectedLoc) return
    const target: DropTarget = selectedLoc.kind === 'row'
      ? { kind: 'row', row: selectedLoc.row, index: selectedLoc.index + (delta > 0 ? 2 : -1) }
      : { kind: 'group', groupId: selectedLoc.groupId, index: selectedLoc.index + (delta > 0 ? 2 : -1) }
    if (target.index < 0) return
    setRows(prev => moveItem(prev, selectedId, target))
  }

  function moveSelectedTo(value: string) {
    if (!selectedId || !value) return
    const [kind, key] = value.split('|')
    const target: DropTarget = kind === 'row'
      ? { kind: 'row', row: Number(key), index: rows[Number(key)].length }
      : { kind: 'group', groupId: key, index: findGroup(rows, key)?.children.length ?? 0 }
    setRows(prev => moveItem(prev, selectedId, target))
  }

  // ── Drag & drop ────────────────────────────────────────────────────────────

  function onDragStart(e: React.DragEvent, id: string) {
    if (!isAdmin) return
    e.stopPropagation()
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id) // required by Firefox
    setDragId(id)
    setSelectedId(id)
  }

  function onDragEnd() {
    setDragId(null)
    setDropTarget(null)
  }

  function acceptDrop(e: React.DragEvent, target: DropTarget) {
    if (!dragId) return
    if (target.kind === 'group' && dragIsGroup) return // dropdowns can't nest
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    setDropTarget(prev => (JSON.stringify(prev) === JSON.stringify(target) ? prev : target))
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    e.stopPropagation()
    if (dragId && dropTarget) setRows(prev => moveItem(prev, dragId, dropTarget))
    onDragEnd()
  }

  const overTopCard = (e: React.DragEvent, row: number, index: number) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const after = e.clientX > rect.left + rect.width / 2
    acceptDrop(e, { kind: 'row', row, index: after ? index + 1 : index })
  }
  const overChild = (e: React.DragEvent, groupId: string, index: number) => {
    if (dragIsGroup) return
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const after = e.clientY > rect.top + rect.height / 2
    acceptDrop(e, { kind: 'group', groupId, index: after ? index + 1 : index })
  }

  const isRowTarget = (row: number, index: number) =>
    dropTarget?.kind === 'row' && dropTarget.row === row && dropTarget.index === index
  const isGroupTarget = (groupId: string, index: number) =>
    dropTarget?.kind === 'group' && dropTarget.groupId === groupId && dropTarget.index === index

  // ── Render ─────────────────────────────────────────────────────────────────

  const leafCount = rows.flat().reduce((n, i) => n + (isNavGroup(i) ? i.children.length : 1), 0)

  if (loading) {
    return <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={14} className="animate-spin" /> Loading nav layout…</div>
  }

  function renderChild(g: NavGroup, child: NavLeaf, ci: number) {
    const Icon = child.icon
    const selected = selectedId === child.href
    return (
      <div
        key={child.href}
        draggable={isAdmin}
        onDragStart={e => onDragStart(e, child.href)}
        onDragEnd={onDragEnd}
        onDragOver={e => overChild(e, g.id, ci)}
        onDrop={onDrop}
        onClick={e => { e.stopPropagation(); setSelectedId(selected ? null : child.href) }}
        className={clsx(
          'relative flex items-center gap-1.5 pl-1 pr-2 py-1 rounded text-xs border bg-white select-none',
          isAdmin && 'cursor-grab active:cursor-grabbing',
          selected ? 'border-amazon-blue ring-1 ring-amazon-blue' : 'border-gray-200 hover:border-gray-300',
          dragId === child.href && 'opacity-40',
        )}
      >
        {isGroupTarget(g.id, ci) && <span className="absolute -top-[3px] left-0 right-0 h-[3px] rounded bg-blue-500" />}
        {isGroupTarget(g.id, ci + 1) && ci === g.children.length - 1 && <span className="absolute -bottom-[3px] left-0 right-0 h-[3px] rounded bg-blue-500" />}
        {isAdmin && <GripVertical size={12} className="text-gray-300 shrink-0" />}
        <Icon size={12} className="text-gray-500 shrink-0" />
        <span className="text-gray-800 truncate">{child.label}</span>
        <span className="ml-auto pl-2 text-[10px] text-gray-400 font-mono truncate max-w-[110px]" title={child.href}>{child.href}</span>
        <AccessTag rule={child.requires} />
      </div>
    )
  }

  function renderTopItem(item: NavTopItem, r: number, i: number, rowLen: number) {
    const id = itemId(item)
    const selected = selectedId === id
    const Icon = item.icon
    const indicatorBefore = isRowTarget(r, i)
    const indicatorAfter = i === rowLen - 1 && isRowTarget(r, i + 1)
    const common = {
      draggable: isAdmin,
      onDragStart: (e: React.DragEvent) => onDragStart(e, id),
      onDragEnd,
      onDrop,
    }

    if (!isNavGroup(item)) {
      return (
        <div key={id} className="relative">
          {indicatorBefore && <span className="absolute -left-[7px] top-0 bottom-0 w-[3px] rounded bg-blue-500" />}
          {indicatorAfter && <span className="absolute -right-[7px] top-0 bottom-0 w-[3px] rounded bg-blue-500" />}
          <div
            {...common}
            onDragOver={e => overTopCard(e, r, i)}
            onClick={() => setSelectedId(selected ? null : id)}
            className={clsx(
              'flex flex-col gap-0.5 px-2.5 py-2 rounded-lg border bg-white shadow-sm select-none min-w-[140px]',
              isAdmin && 'cursor-grab active:cursor-grabbing',
              selected ? 'border-amazon-blue ring-1 ring-amazon-blue' : 'border-gray-200 hover:border-gray-300',
              dragId === id && 'opacity-40',
            )}
          >
            <div className="flex items-center gap-1.5">
              {isAdmin && <GripVertical size={13} className="text-gray-300 shrink-0" />}
              <Icon size={14} className="text-gray-600 shrink-0" />
              <span className="text-sm font-medium text-gray-900">{item.label}</span>
            </div>
            <div className="flex items-center gap-1 pl-[34px]">
              <span className="text-[10px] text-gray-400 font-mono">{item.href}</span>
              <AccessTag rule={item.requires} />
            </div>
          </div>
        </div>
      )
    }

    const editing = editingGroup?.id === item.id
    const custom = item.id.startsWith('custom:')
    return (
      <div key={id} className="relative">
        {indicatorBefore && <span className="absolute -left-[7px] top-0 bottom-0 w-[3px] rounded bg-blue-500" />}
        {indicatorAfter && <span className="absolute -right-[7px] top-0 bottom-0 w-[3px] rounded bg-blue-500" />}
        <div
          {...common}
          onDragOver={e => overTopCard(e, r, i)}
          className={clsx(
            'flex flex-col rounded-lg border bg-gray-50 shadow-sm w-[260px]',
            selected ? 'border-amazon-blue ring-1 ring-amazon-blue' : 'border-gray-300',
            dragId === id && 'opacity-40',
          )}
        >
          {/* Group header (drag handle for the whole dropdown) */}
          <div
            onClick={() => setSelectedId(selected ? null : id)}
            className={clsx(
              'flex items-center gap-1.5 px-2.5 py-2 rounded-t-lg bg-slate-800 text-white select-none',
              isAdmin && 'cursor-grab active:cursor-grabbing',
            )}
          >
            {isAdmin && <GripVertical size={13} className="text-white/40 shrink-0" />}
            <Icon size={14} className="shrink-0" />
            {editing ? (
              <form
                className="flex items-center gap-1 flex-1"
                onSubmit={e => { e.preventDefault(); renameGroup(item.id, editingGroup.label) }}
                onClick={e => e.stopPropagation()}
              >
                <input
                  autoFocus
                  value={editingGroup.label}
                  maxLength={60}
                  onChange={e => setEditingGroup({ id: item.id, label: e.target.value })}
                  onKeyDown={e => { if (e.key === 'Escape') setEditingGroup(null) }}
                  className="flex-1 min-w-0 text-sm text-gray-900 rounded px-1 py-0.5"
                />
                <button type="submit" title="Apply" className="p-0.5 hover:bg-white/10 rounded"><Check size={13} /></button>
                <button type="button" title="Cancel" onClick={() => setEditingGroup(null)} className="p-0.5 hover:bg-white/10 rounded"><X size={13} /></button>
              </form>
            ) : (
              <>
                <span className="text-sm font-semibold truncate">{item.label}</span>
                <ChevronDown size={12} className="text-white/60 shrink-0" />
                {custom && <span className="text-[9px] uppercase tracking-wide bg-white/15 rounded px-1">custom</span>}
                <span className="ml-auto text-[10px] text-white/60 shrink-0">{item.children.length}</span>
                {isAdmin && (
                  <>
                    <button type="button" title="Rename dropdown"
                      onClick={e => { e.stopPropagation(); setEditingGroup({ id: item.id, label: item.label }) }}
                      className="p-0.5 rounded hover:bg-white/10 text-white/70 hover:text-white"><Pencil size={12} /></button>
                    <button type="button" title="Delete dropdown (items move to top level)"
                      onClick={e => { e.stopPropagation(); deleteGroup(item) }}
                      className="p-0.5 rounded hover:bg-white/10 text-white/70 hover:text-red-300"><Trash2 size={12} /></button>
                  </>
                )}
              </>
            )}
          </div>
          {item.requires && <div className="px-2.5 pt-1.5"><AccessTag rule={item.requires} /></div>}

          {/* Children (drop zone for links) */}
          <div
            className={clsx(
              'flex flex-col gap-1 p-2 border-l-2 ml-3 my-1',
              dragId && !dragIsGroup ? 'border-blue-200' : 'border-gray-200',
            )}
            onDragOver={e => { if (!dragIsGroup) acceptDrop(e, { kind: 'group', groupId: item.id, index: item.children.length }) }}
            onDrop={onDrop}
          >
            {item.children.map((c, ci) => renderChild(item, c, ci))}
            {item.children.length === 0 && (
              <div className={clsx(
                'text-[11px] italic text-center py-2 rounded border border-dashed',
                isGroupTarget(item.id, 0) ? 'border-blue-500 bg-blue-50 text-blue-600' : 'border-gray-300 text-gray-400',
              )}>
                Empty — drop links here (hidden in nav while empty)
              </div>
            )}
            {item.children.length > 0 && dragId && !dragIsGroup && (
              <div className={clsx(
                'text-[10px] text-center py-1 rounded border border-dashed',
                isGroupTarget(item.id, item.children.length) ? 'border-blue-500 bg-blue-50 text-blue-600' : 'border-gray-300 text-gray-400',
              )}>
                Drop to add to “{item.label}”
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  const moveOptions = selectedId ? [
    ...rows.map((_, r) => ({ value: `row|${r}`, label: `${ROW_LABELS[r] ?? `Row ${r + 1}`} (top level)` })),
    ...(selectedIsGroup ? [] : rows.flat().filter(isNavGroup).map(g => ({ value: `group|${g.id}`, label: `Dropdown: ${g.label}` }))),
  ] : []
  const selectedLabel = selectedId
    ? (() => {
        const loc = selectedLoc
        if (!loc) return null
        if (loc.kind === 'row') return rows[loc.row][loc.index].label
        return (rows[loc.row][loc.groupIndex] as NavGroup).children[loc.index].label
      })()
    : null

  return (
    <div className="space-y-4">
      {/* Status + actions */}
      <div className="flex flex-wrap items-center gap-2">
        <span className={clsx(
          'text-xs font-medium rounded-full px-2 py-0.5 border',
          hasOverride ? 'bg-indigo-50 text-indigo-700 border-indigo-200' : 'bg-gray-50 text-gray-600 border-gray-200',
        )}>
          {hasOverride ? 'Custom layout' : 'Default layout'}
        </span>
        {hasOverride && updatedAt && (
          <span className="text-xs text-gray-400">saved {new Date(updatedAt).toLocaleString()}</span>
        )}
        {dirty && (
          <span className="text-xs font-medium rounded-full px-2 py-0.5 bg-amber-50 text-amber-700 border border-amber-200">
            Unsaved changes
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {isAdmin ? (
            <>
              <button type="button" onClick={handleReset} disabled={saving || (!hasOverride && !dirty)}
                title={hasOverride ? 'Delete the saved layout and use the default' : 'Already using the default layout'}
                className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40">
                <RotateCcw size={14} /> Reset to default
              </button>
              <button type="button" onClick={handleCancel} disabled={saving || !dirty}
                className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40">
                <Undo2 size={14} /> Cancel
              </button>
              <button type="button" onClick={handleSave} disabled={saving || !dirty}
                className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md bg-amazon-blue text-white hover:opacity-90 disabled:opacity-40">
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save
              </button>
            </>
          ) : (
            <span className="flex items-center gap-1 text-xs text-gray-500"><Lock size={12} /> View only — admins can edit the nav</span>
          )}
        </div>
      </div>

      {isAdmin && (
        <p className="text-xs text-gray-500">
          Drag buttons to reorder them or move them between rows. Drag dropdown items into another dropdown, or out onto a row to make them top-level buttons.
          Drop a top-level link onto a dropdown’s item list to nest it. Or click an item and use the controls below.
          Items restricted by role stay restricted wherever they’re placed.
        </p>
      )}

      {/* Selection toolbar (non-drag alternative) */}
      {isAdmin && selectedId && selectedLoc && (
        <div className="flex flex-wrap items-center gap-2 text-xs bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
          <span className="text-gray-600">Selected:</span>
          <span className="font-semibold text-gray-900">{selectedLabel}</span>
          <button type="button" onClick={() => nudge(-1)} title="Move earlier"
            className="flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-white hover:bg-blue-100"><ArrowLeft size={12} /> Earlier</button>
          <button type="button" onClick={() => nudge(1)} title="Move later"
            className="flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-white hover:bg-blue-100">Later <ArrowRight size={12} /></button>
          <label className="flex items-center gap-1">
            <span className="text-gray-600">Move to</span>
            <select value="" onChange={e => moveSelectedTo(e.target.value)}
              className="border border-blue-200 rounded px-1.5 py-1 bg-white">
              <option value="">Choose…</option>
              {moveOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => setSelectedId(null)} className="ml-auto p-1 rounded hover:bg-blue-100" title="Deselect"><X size={12} /></button>
        </div>
      )}

      {/* Tree chart */}
      <div className="rounded-xl border border-gray-200 bg-white p-4 overflow-x-auto">
        <div className="inline-flex items-center gap-2 rounded-lg bg-slate-900 text-white px-3 py-1.5 text-sm font-semibold">
          <Navigation size={14} /> Top Nav
          <span className="text-[10px] font-normal text-white/60">{leafCount} pages</span>
        </div>

        <div className="ml-4 border-l-2 border-gray-200">
          {rows.map((row, r) => (
            <div key={r} className="relative pl-6 pt-4">
              {/* connector */}
              <span className="absolute left-0 top-[30px] w-5 border-t-2 border-gray-200" />
              <div className="flex items-center gap-2 mb-2">
                <span className="text-[11px] font-bold uppercase tracking-widest text-gray-500">{ROW_LABELS[r] ?? `Row ${r + 1}`}</span>
                <span className="text-[10px] text-gray-400">{row.length} button{row.length === 1 ? '' : 's'}</span>
                {r === rows.length - 1 && <span className="text-[10px] text-gray-400">· mobile menu lists all rows in order</span>}
              </div>
              <div
                className={clsx(
                  'flex flex-wrap items-start gap-3 p-3 rounded-lg border-2 border-dashed min-h-[64px] transition-colors',
                  dropTarget?.kind === 'row' && dropTarget.row === r ? 'border-blue-300 bg-blue-50/40' : 'border-transparent bg-gray-50/60',
                )}
                onDragOver={e => acceptDrop(e, { kind: 'row', row: r, index: row.length })}
                onDrop={onDrop}
              >
                {row.map((item, i) => renderTopItem(item, r, i, row.length))}
                {row.length === 0 && <span className="text-xs italic text-gray-400 self-center">Empty row — drop buttons here</span>}

                {isAdmin && (newGroupRow === r ? (
                  <form
                    onSubmit={e => { e.preventDefault(); addGroup(r) }}
                    className="flex items-center gap-1 self-center"
                  >
                    <input autoFocus value={newGroupLabel} maxLength={60} placeholder="Dropdown name"
                      onChange={e => setNewGroupLabel(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Escape') { setNewGroupRow(null); setNewGroupLabel('') } }}
                      className="text-sm border border-gray-300 rounded px-2 py-1 w-40" />
                    <button type="submit" disabled={!newGroupLabel.trim()}
                      className="p-1 rounded bg-amazon-blue text-white disabled:opacity-40"><Check size={14} /></button>
                    <button type="button" onClick={() => { setNewGroupRow(null); setNewGroupLabel('') }}
                      className="p-1 rounded border border-gray-300 text-gray-600"><X size={14} /></button>
                  </form>
                ) : (
                  <button type="button" onClick={() => { setNewGroupRow(r); setNewGroupLabel('') }}
                    className="self-center flex items-center gap-1 text-xs text-gray-500 hover:text-amazon-blue px-2 py-1.5 rounded border border-dashed border-gray-300 hover:border-amazon-blue">
                    <Plus size={12} /> New dropdown
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
