'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Loader2, Plus, Table2, Trash2, Users, Pencil, Share2, Link2,
} from 'lucide-react'
import { toast } from 'sonner'
import { clsx } from 'clsx'

type SheetRow = {
  id: string
  name: string
  ownerId: string
  ownerName: string
  lastEditedAt: string
  lastEditedByName: string
  mine: boolean
  permission: string
}

function formatWhen(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}

export default function ActiveSheetsList() {
  const router = useRouter()
  const [owned, setOwned] = useState<SheetRow[]>([])
  const [shared, setShared] = useState<SheetRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [setupRequired, setSetupRequired] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [showCreate, setShowCreate] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/active-sheets')
      const data = await res.json().catch(() => ({}))
      if (res.status === 503 && data.setupRequired) {
        setSetupRequired(true)
        setOwned([])
        setShared([])
        return
      }
      if (!res.ok) throw new Error(data.error || 'Could not load sheets')
      setSetupRequired(false)
      setOwned(data.owned ?? [])
      setShared(data.shared ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load sheets')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function createSheet() {
    const name = newName.trim() || 'Untitled sheet'
    setCreating(true)
    try {
      const res = await fetch('/api/active-sheets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not create sheet')
      router.push(`/active-sheets/${data.id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create sheet')
    } finally {
      setCreating(false)
    }
  }

  async function renameSheet(sheet: SheetRow) {
    const next = window.prompt('Rename sheet', sheet.name)
    if (next == null) return
    const name = next.trim()
    if (!name || name === sheet.name) return
    const res = await fetch(`/api/active-sheets/${sheet.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not rename sheet')
      return
    }
    toast.success('Sheet renamed')
    load()
  }

  async function deleteSheet(sheet: SheetRow) {
    if (!window.confirm(`Delete “${sheet.name}”? This cannot be undone.`)) return
    const res = await fetch(`/api/active-sheets/${sheet.id}`, { method: 'DELETE' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not delete sheet')
      return
    }
    toast.success('Sheet deleted')
    load()
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <Table2 className="h-6 w-6 text-amazon-blue" />
            ActiveSheets
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Shared warehouse spreadsheets. Create a sheet, share it, and edit together without emailing Excel files.
          </p>
        </div>
        <button
          type="button"
          onClick={() => { setNewName(''); setShowCreate(true) }}
          className="btn-primary self-start"
        >
          <Plus className="h-4 w-4" /> New sheet
        </button>
      </div>

      {setupRequired && (
        <div className="card p-4 mb-4 border-amber-200 bg-amber-50 text-amber-900 text-sm">
          ActiveSheets tables are not on this database yet. Apply
          {' '}<code className="text-xs">prisma/migrations/20261230000000_active_sheets/migration.sql</code>
          {' '}and reload.
        </div>
      )}

      {error && (
        <div className="card p-4 mb-4 border-red-200 bg-red-50 text-red-800 text-sm">{error}</div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-gray-500 py-12 justify-center">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading sheets…
        </div>
      ) : (
        <div className="space-y-8">
          <SheetTable
            title="My sheets"
            empty="You have not created a sheet yet."
            rows={owned}
            onRename={renameSheet}
            onDelete={deleteSheet}
            canDelete
          />
          <SheetTable
            title="Shared with me"
            empty="No sheets have been shared with you yet."
            rows={shared}
            onRename={renameSheet}
            onDelete={deleteSheet}
            canDelete={false}
          />
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setShowCreate(false)}>
          <div className="card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-semibold mb-3">New ActiveSheet</h2>
            <label className="label">Name</label>
            <input
              autoFocus
              className="input"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') createSheet() }}
              placeholder="e.g. Incoming serials 12/30"
            />
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" className="btn-ghost" onClick={() => setShowCreate(false)}>Cancel</button>
              <button type="button" className="btn-primary" disabled={creating} onClick={createSheet}>
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function SheetTable({
  title, empty, rows, onRename, onDelete, canDelete,
}: {
  title: string
  empty: string
  rows: SheetRow[]
  onRename: (sheet: SheetRow) => void
  onDelete: (sheet: SheetRow) => void
  canDelete: boolean
}) {
  return (
    <section>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500 mb-2">{title}</h2>
      <div className="card overflow-hidden">
        {rows.length === 0 ? (
          <p className="p-6 text-sm text-gray-500">{empty}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-900/40 text-left text-xs uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-4 py-2 font-semibold">Name</th>
                  <th className="px-4 py-2 font-semibold">Owner</th>
                  <th className="px-4 py-2 font-semibold">Last edited</th>
                  <th className="px-4 py-2 font-semibold">Last edited by</th>
                  <th className="px-4 py-2 font-semibold">Access</th>
                  <th className="px-4 py-2 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((sheet) => (
                  <tr key={sheet.id} className="border-t border-gray-100 dark:border-gray-800 hover:bg-gray-50/80 dark:hover:bg-gray-900/30">
                    <td className="px-4 py-3">
                      <Link href={`/active-sheets/${sheet.id}`} className="font-medium text-amazon-blue hover:underline">
                        {sheet.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-gray-700 dark:text-gray-300">{sheet.ownerName}</td>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-400 whitespace-nowrap">{formatWhen(sheet.lastEditedAt)}</td>
                    <td className="px-4 py-3 text-gray-700 dark:text-gray-300">{sheet.lastEditedByName}</td>
                    <td className="px-4 py-3">
                      <span className={clsx(
                        'badge',
                        sheet.permission === 'OWNER' ? 'badge-blue' : sheet.permission === 'EDIT' ? 'badge-green' : 'badge-gray',
                      )}>
                        {sheet.permission === 'OWNER' ? 'Owner' : sheet.permission === 'EDIT' ? 'Can edit' : 'View only'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          className="p-1.5 rounded hover:bg-gray-100 text-gray-500"
                          title="Copy link to share"
                          onClick={() => {
                            const url = `${window.location.origin}/active-sheets/${sheet.id}`
                            if (navigator.clipboard?.writeText) {
                              navigator.clipboard.writeText(url)
                                .then(() => toast.success('Link copied — paste it in chat to share'))
                                .catch(() => toast.error('Could not copy link'))
                            } else {
                              toast.error('Clipboard not available')
                            }
                          }}
                        >
                          <Link2 className="h-4 w-4" />
                        </button>
                        {(sheet.permission === 'OWNER' || sheet.permission === 'EDIT') && (
                          <button type="button" className="p-1.5 rounded hover:bg-gray-100 text-gray-500" title="Rename" onClick={() => onRename(sheet)}>
                            <Pencil className="h-4 w-4" />
                          </button>
                        )}
                        {sheet.permission === 'OWNER' && (
                          <Link href={`/active-sheets/${sheet.id}?share=1`} className="p-1.5 rounded hover:bg-gray-100 text-gray-500" title="Share">
                            <Share2 className="h-4 w-4" />
                          </Link>
                        )}
                        {canDelete && sheet.permission === 'OWNER' && (
                          <button type="button" className="p-1.5 rounded hover:bg-red-50 text-gray-500 hover:text-red-600" title="Delete" onClick={() => onDelete(sheet)}>
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                        {sheet.permission !== 'OWNER' && (
                          <span className="inline-flex items-center gap-1 text-xs text-gray-400 px-1">
                            <Users className="h-3.5 w-3.5" /> Shared
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}
