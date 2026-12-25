'use client'
/**
 * Admin "User Activity" monitor. Shows every page each user opens (web + mobile)
 * with filters (user, search, surface, date range), pagination, live auto-refresh,
 * and a count of who's active right now. Reads GET /api/activity (ADMIN only).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { clsx } from 'clsx'
import { Monitor, Smartphone, RefreshCw, Search, Circle, User as UserIcon, ChevronLeft, ChevronRight } from 'lucide-react'

interface Row { id: string; userId: string; userLabel: string; role: string | null; path: string; label: string | null; surface: string; ip: string | null; createdAt: string }
interface Facet { userId: string; userLabel: string; views: number; lastActive: string }

const fmt = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })
const fmtShort = (iso: string) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
const isOnline = (iso: string) => iso && Date.now() - new Date(iso).getTime() < 5 * 60_000

export default function ActivityLogViewer() {
  const [rows, setRows] = useState<Row[]>([])
  const [users, setUsers] = useState<Facet[]>([])
  const [onlineCount, setOnlineCount] = useState(0)
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [loading, setLoading] = useState(false)

  const [userId, setUserId] = useState('')
  const [q, setQ] = useState('')
  const [surface, setSurface] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [page, setPage] = useState(1)
  const [auto, setAuto] = useState(true)

  const qDebounce = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [qInput, setQInput] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: '100' })
      if (userId) p.set('userId', userId)
      if (q) p.set('q', q)
      if (surface) p.set('surface', surface)
      if (startDate) p.set('startDate', new Date(startDate).toISOString())
      if (endDate) p.set('endDate', new Date(endDate + 'T23:59:59').toISOString())
      const r = await fetch(`/api/activity?${p}`, { cache: 'no-store' })
      if (r.ok) {
        const d = await r.json()
        setRows(d.data); setUsers(d.users); setOnlineCount(d.onlineCount)
        setTotal(d.pagination.total); setTotalPages(d.pagination.totalPages)
      }
    } finally { setLoading(false) }
  }, [page, userId, q, surface, startDate, endDate])

  useEffect(() => { load() }, [load])

  // Debounce the search box into `q`.
  useEffect(() => {
    if (qDebounce.current) clearTimeout(qDebounce.current)
    qDebounce.current = setTimeout(() => { setQ(qInput.trim()); setPage(1) }, 350)
    return () => { if (qDebounce.current) clearTimeout(qDebounce.current) }
  }, [qInput])

  // Live auto-refresh (only when viewing the first page, newest-first).
  useEffect(() => {
    if (!auto || page !== 1) return
    const id = window.setInterval(load, 10_000)
    return () => clearInterval(id)
  }, [auto, page, load])

  const activeUser = users.find(u => u.userId === userId)

  return (
    <div className="h-full flex flex-col">
      {/* Filter bar */}
      <div className="px-4 py-3 border-b bg-white flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 rounded-lg border border-gray-300 px-2.5 bg-white">
          <UserIcon size={14} className="text-gray-400" />
          <select value={userId} onChange={e => { setUserId(e.target.value); setPage(1) }} className="text-sm py-1.5 outline-none bg-transparent max-w-[220px]">
            <option value="">All users ({users.length})</option>
            {users.map(u => (
              <option key={u.userId} value={u.userId}>{u.userLabel} · {u.views}{isOnline(u.lastActive) ? ' · online' : ''}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5 rounded-lg border border-gray-300 px-2.5 bg-white flex-1 min-w-[180px] max-w-[320px]">
          <Search size={14} className="text-gray-400" />
          <input value={qInput} onChange={e => setQInput(e.target.value)} placeholder="Search page, path, or user…" className="flex-1 text-sm py-1.5 outline-none bg-transparent" />
        </div>

        <select value={surface} onChange={e => { setSurface(e.target.value); setPage(1) }} className="text-sm py-1.5 px-2 rounded-lg border border-gray-300 bg-white outline-none">
          <option value="">All devices</option>
          <option value="web">Desktop</option>
          <option value="mobile">Mobile</option>
        </select>

        <input type="date" value={startDate} onChange={e => { setStartDate(e.target.value); setPage(1) }} className="text-sm py-1.5 px-2 rounded-lg border border-gray-300 bg-white outline-none" />
        <span className="text-gray-400 text-sm">→</span>
        <input type="date" value={endDate} onChange={e => { setEndDate(e.target.value); setPage(1) }} className="text-sm py-1.5 px-2 rounded-lg border border-gray-300 bg-white outline-none" />

        <button onClick={() => setAuto(a => !a)} className={clsx('flex items-center gap-1.5 text-sm font-medium rounded-lg px-3 py-1.5 border', auto ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-white border-gray-300 text-gray-600')}>
          <RefreshCw size={14} /> {auto ? 'Live' : 'Paused'}
        </button>

        <div className="ml-auto flex items-center gap-1.5 text-sm text-gray-600">
          <Circle size={9} className="fill-emerald-500 text-emerald-500" />
          <span className="font-semibold text-gray-900">{onlineCount}</span> online now
        </div>
      </div>

      {(userId || q || surface || startDate || endDate) && (
        <div className="px-4 py-1.5 bg-gray-50 border-b text-xs text-gray-500 flex items-center gap-2">
          <span>{total.toLocaleString()} matching events{activeUser ? ` for ${activeUser.userLabel}` : ''}</span>
          <button onClick={() => { setUserId(''); setQInput(''); setQ(''); setSurface(''); setStartDate(''); setEndDate(''); setPage(1) }} className="text-amazon-blue hover:underline">Clear filters</button>
        </div>
      )}

      {/* Table */}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-gray-100 text-gray-600 text-xs uppercase tracking-wide">
            <tr>
              <th className="text-left font-semibold px-4 py-2 w-[170px]">Time</th>
              <th className="text-left font-semibold px-4 py-2">User</th>
              <th className="text-left font-semibold px-4 py-2 w-[90px]">Role</th>
              <th className="text-left font-semibold px-4 py-2 w-[70px]">Device</th>
              <th className="text-left font-semibold px-4 py-2">Page</th>
              <th className="text-left font-semibold px-4 py-2">Path</th>
              <th className="text-left font-semibold px-4 py-2 w-[130px]">IP</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && !loading ? (
              <tr><td colSpan={7} className="text-center text-gray-400 py-10">No activity recorded yet.</td></tr>
            ) : rows.map(r => (
              <tr key={r.id} className="border-b border-gray-100 hover:bg-gray-50">
                <td className="px-4 py-1.5 text-gray-500 whitespace-nowrap">{fmt(r.createdAt)}</td>
                <td className="px-4 py-1.5">
                  <button onClick={() => { setUserId(r.userId); setPage(1) }} className="font-medium text-gray-900 hover:text-amazon-blue hover:underline text-left">{r.userLabel}</button>
                </td>
                <td className="px-4 py-1.5 text-gray-500 text-xs">{r.role ?? '—'}</td>
                <td className="px-4 py-1.5 text-gray-400">{r.surface === 'mobile' ? <Smartphone size={15} /> : <Monitor size={15} />}</td>
                <td className="px-4 py-1.5 text-gray-700 truncate max-w-[260px]">{r.label || '—'}</td>
                <td className="px-4 py-1.5"><code className="text-xs text-amazon-blue">{r.path}</code></td>
                <td className="px-4 py-1.5 text-gray-400 text-xs font-mono">{r.ip ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="px-4 py-2 border-t bg-white flex items-center justify-between text-sm">
        <span className="text-gray-500">{total.toLocaleString()} events</span>
        <div className="flex items-center gap-2">
          <button disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))} className="p-1.5 rounded border border-gray-300 disabled:opacity-40"><ChevronLeft size={16} /></button>
          <span className="text-gray-600">Page {page} / {totalPages || 1}</span>
          <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} className="p-1.5 rounded border border-gray-300 disabled:opacity-40"><ChevronRight size={16} /></button>
        </div>
      </div>
    </div>
  )
}
