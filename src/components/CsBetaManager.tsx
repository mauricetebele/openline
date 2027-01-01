'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import {
  AlertCircle, AlertTriangle, Bell, CheckCircle2, ChevronDown, ChevronLeft, Image as ImageIcon, Inbox, Languages, Loader2, MessageSquare, Package, Paperclip,
  RefreshCcw, Search, Send, Settings, Shield, Sparkles, X, XCircle, FileText, ExternalLink, Ban, PenLine, Lock, LockOpen,
} from 'lucide-react'
import OrderDetailView from './OrderDetailView'
import CsBetaBuyerMessage from './CsBetaBuyerMessage'
import CsBetaNewOutboundModal from './CsBetaNewOutboundModal'
import ReturnLabelManager from './ReturnLabelManager'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'
import { useAuth } from '@/context/AuthContext'
import { parseEscalationNote } from '@/lib/cs-beta/escalation'
import {
  englishViewCaption,
  resolveCsBetaResponseLanguage,
  shouldOfferCsBetaEnglishTranslate,
} from '@/lib/cs-beta/language'
import { threadMatchesCsBetaSearch } from '@/lib/cs-beta/search'
import { isCsBetaAngryCustomer } from '@/lib/cs-beta/angry-customer'
import { latestAmazonNoResponseNeededUrl } from '@/lib/cs-beta/no-response-needed'
import {
  classifyCsBetaMessageType,
  csBetaMessageTypeLabel,
  type CsBetaMessageType,
} from '@/lib/cs-beta/message-type'
import { csBetaShouldShowProposedResponse } from '@/lib/cs-beta/needs-reply'

type Status = 'NEEDS_REVIEW' | 'APPROVED' | 'SENT' | 'REJECTED' | 'SEND_FAILED' | 'NO_RESPONSE_NEEDED'
type Decision = 'APPROVE_AS_IS' | 'EDIT_AND_APPROVE' | 'REJECT'

interface Attachment { url: string | null; filename: string; contentType: string; size: number }
interface ThreadRow {
  id: string; amazonOrderId: string | null; buyerAlias: string; buyerName: string | null
  subject: string | null; status: Status; summary: string | null; confidence: number | null
  isSample: boolean; lastMessageAt: string; messageCount: number
  rewriteStatus?: string | null
  hasActiveEscalation?: boolean
  messageType?: CsBetaMessageType | string | null
  angryCustomer?: boolean
  amazonNoResponseNeededUrl?: string | null
  adminOnly?: boolean
  takenOverByLabel?: string | null
  // summary stays on the list payload so client search can still match inquiry text
}
interface Message {
  id: string; direction: 'INBOUND' | 'OUTBOUND'; sender: string; bodyText: string
  receivedAt: string; attachments: Attachment[]; kind?: string | null
}
interface Feedback {
  id: string; decision: Decision; editedResponse: string | null; reason: string
  reviewerName: string; reviewerEmail: string; createdAt: string
}
interface SendAttempt { id: string; status: string; error: string | null; sentAt: string }
interface MailboxStatus { address: string; connected: boolean; reason: string | null }
interface Guideline {
  id: string; body: string; status: 'PROPOSED' | 'APPROVED' | 'REJECTED'
  proposedBy: string; reviewedByName: string | null; reviewedAt: string | null
}
interface OrderContext {
  found: boolean
  reason: string | null
  message: string | null
  order: null | {
    id: string; amazonOrderId: string; olmNumber: number | null; purchaseDate: string
    orderStatus: string; workflowStatus: string; fulfillmentChannel: string | null
    orderTotal: number | null; currency: string | null; shipToName: string | null
    shipToCity: string | null; shipToState: string | null
    isBuyerRequestedCancel: boolean; buyerCancelReason: string | null
    isReplacement: boolean | null; replacedOrderId: string | null
    internalNotes: string | null
    packages: { carrier: string | null; trackingNumber: string | null }[]
    items: { sku: string | null; title: string | null; quantity: number; itemPrice: number | null; grade: string | null }[]
  }
  returns?: {
    mfn: { returnStatus: string | null; returnReason: string | null; buyerComment: string | null; resolution: string | null; trackingNumber: string | null }[]
    fba: { status: string | null; reason: string | null; customerComments: string | null; sku: string }[]
  }
  refunds?: {
    finances: { amount: number | null; postedDate: string; sku: string | null }[]
    fba: { refundAmount: number | null; refundDate: string; sku: string | null }[]
    issued: { amount: number | null; reason: string; feedStatus: string | null; createdAt: string }[]
  }
  replacements?: { replacementOrderId: string; originalOrderId: string; title: string; shippedAt: string | null }[]
}

const STATUS_LABEL: Record<Status, string> = {
  NEEDS_REVIEW: 'Needs review',
  APPROVED: 'Approved',
  SENT: 'Sent',
  REJECTED: 'Rejected',
  SEND_FAILED: 'Send failed',
  NO_RESPONSE_NEEDED: 'No Response Needed',
}
const STATUS_CLASS: Record<Status, string> = {
  NEEDS_REVIEW: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-blue-100 text-blue-800',
  SENT: 'bg-green-100 text-green-800',
  REJECTED: 'bg-red-100 text-red-800',
  SEND_FAILED: 'bg-orange-100 text-orange-800',
  NO_RESPONSE_NEEDED: 'bg-slate-200 text-slate-800',
}

const fmtDT = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmtD = (iso: string) => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
const money = (n: number | null, c: string | null) => n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: c ?? 'USD' })
const fmtSize = (n: number) => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`
const OUTBOUND_ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.txt,.docx,application/pdf,image/png,image/jpeg,image/gif,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const OUTBOUND_PHOTO_ACCEPT = 'image/*,.heic,.heif,image/heic,image/heif,image/jpeg,image/png,image/gif'
const OUTBOUND_MAX_TOTAL = 10 * 1024 * 1024
const OUTBOUND_IMAGE_COMPRESS_OVER = 3.5 * 1024 * 1024
const FILE_INPUT_HIDDEN = 'absolute w-px h-px p-0 -m-px overflow-hidden whitespace-nowrap border-0'
const REWRITE_POLL_MS = 2000
const REWRITE_POLL_TIMEOUT_MS = 90_000
const SEARCH_DEBOUNCE_MS = 250

const TOUCH_BTN = 'min-h-[44px] lg:min-h-0'
const FIELD = 'w-full rounded-md border border-gray-300 dark:border-gray-600 dark:bg-gray-800 px-2.5 py-2 lg:py-1.5 text-base sm:text-sm'

function uploadCsBetaFiles(
  threadId: string,
  files: File[],
  onProgress: (pct: number) => void,
  path: 'attachments' | 'follow-up-attachments' = 'attachments',
  existing: Attachment[] = [],
): Promise<{ attachments: Attachment[] }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/cs-beta/${threadId}/${path}`)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onload = () => {
      try {
        const d = JSON.parse(xhr.responseText || '{}')
        if (xhr.status >= 200 && xhr.status < 300) resolve({ attachments: d.attachments ?? [] })
        else reject(new Error(d.error || 'Upload failed'))
      } catch {
        reject(new Error('Upload failed'))
      }
    }
    xhr.onerror = () => reject(new Error('Upload failed'))
    const fd = new FormData()
    files.forEach(f => fd.append('file', f))
    if (path === 'follow-up-attachments') fd.append('existing', JSON.stringify(existing))
    xhr.send(fd)
  })
}

function base64ToFile(b64: string, filename: string, mime: string): File {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], filename, { type: mime })
}

function isHeicLike(file: File): boolean {
  const type = (file.type || '').toLowerCase()
  return type === 'image/heic' || type === 'image/heif' || /\.(heic|heif)$/i.test(file.name)
}

function jpegNameFrom(file: File): string {
  const base = (file.name || 'photo').replace(/\.[^.]+$/, '') || 'photo'
  return `${base}.jpg`
}

async function canvasToJpegFile(source: CanvasImageSource, width: number, height: number, name: string): Promise<File> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not prepare this photo.')
  ctx.drawImage(source, 0, 0, width, height)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86))
  if (!blob) throw new Error('Could not prepare this photo.')
  return new File([blob], name, { type: 'image/jpeg' })
}

async function decodeImageFile(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file)
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Could not read this photo.'))
      el.src = url
    })
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

async function prepareOutboundFile(file: File): Promise<File> {
  const imageLike = file.type.startsWith('image/') || isHeicLike(file)
  if (!imageLike) return file
  const needsConvert = isHeicLike(file) || file.size > OUTBOUND_IMAGE_COMPRESS_OVER
  if (!needsConvert) return file
  const decoded = await decodeImageFile(file)
  try {
    const maxEdge = 2048
    const scale = Math.min(1, maxEdge / Math.max(decoded.width, decoded.height, 1))
    const width = Math.max(1, Math.round(decoded.width * scale))
    const height = Math.max(1, Math.round(decoded.height * scale))
    return await canvasToJpegFile(decoded.source, width, height, jpegNameFrom(file))
  } finally {
    decoded.close()
  }
}

async function prepareOutboundFiles(files: File[]): Promise<File[]> {
  const out: File[] = []
  for (const file of files) out.push(await prepareOutboundFile(file))
  return out
}

function orderContextSummary(o: OrderContext): string {
  if (!o.found || !o.order) return o.message || 'No matching order'
  const item = o.order.items[0]?.title || o.order.items[0]?.sku || 'Order'
  const ret = o.returns?.mfn[0]?.returnStatus || o.returns?.fba[0]?.status
  return [item, o.order.orderStatus, ret ? `Return ${ret}` : null].filter(Boolean).join(' · ')
}

export default function CsBetaManager({
  alertsHref,
  phoneShell = false,
}: {
  alertsHref?: string | null
  phoneShell?: boolean
} = {}) {
  const { user } = useAuth()
  const isAdmin = user?.role === 'ADMIN' || (user?.secondaryRoles ?? []).includes('ADMIN')
  const resolvedAlertsHref = alertsHref === undefined ? (isAdmin ? '/cs-beta/alerts' : null) : alertsHref
  const [alertCount, setAlertCount] = useState(0)
  const [filter, setFilter] = useState<'ALL' | Status>('NEEDS_REVIEW')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [threads, setThreads] = useState<ThreadRow[]>([])
  const [unfilteredThreads, setUnfilteredThreads] = useState<ThreadRow[]>([])
  const [searching, setSearching] = useState(false)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [stats, setStats] = useState({ reviewed: 0, approvalAsIsRate: null as number | null, averageConfidence: null as number | null })
  const [mailbox, setMailbox] = useState<MailboxStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [guidelines, setGuidelines] = useState<Guideline[]>([])
  const [ingestBusy, setIngestBusy] = useState(false)
  const [ingestNotice, setIngestNotice] = useState<string | null>(null)
  const [ingestError, setIngestError] = useState<string | null>(null)
  const [showOutbound, setShowOutbound] = useState(false)
  const [tab, setTab] = useState<'threads' | 'guidelines'>('threads')
  const ingestTimers = useRef<number[]>([])
  const searchInputRef = useRef<HTMLInputElement>(null)
  const listRequestId = useRef(0)
  const loadedOnce = useRef(false)
  const loadedFilter = useRef(filter)
  const unfilteredFilter = useRef<'ALL' | Status | null>(null)
  const prevSearchEmpty = useRef(true)

  useEffect(() => {
    const handle = window.setTimeout(() => setDebouncedSearch(search.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(handle)
  }, [search])

  // When a search is initiated (search goes from empty → typed), broaden the
  // list from "Needs review" to "All" so the search spans every thread.
  useEffect(() => {
    const nowEmpty = !search.trim()
    if (prevSearchEmpty.current && !nowEmpty && filter !== 'ALL') {
      setFilter('ALL')
      setUnfilteredThreads([])
      unfilteredFilter.current = null
    }
    prevSearchEmpty.current = nowEmpty
  }, [search, filter])

  const loadList = useCallback((opts?: { silent?: boolean }) => {
    const requestId = ++listRequestId.current
    const q = debouncedSearch
    if (!opts?.silent) setLoading(true)
    else if (q) setSearching(true)
    const params = new URLSearchParams()
    if (filter !== 'ALL') params.set('status', filter)
    if (q) params.set('q', q)
    const qs = params.toString()
    const unfilteredParams = new URLSearchParams()
    if (filter !== 'ALL') unfilteredParams.set('status', filter)
    const unfilteredQs = unfilteredParams.toString()
    const needsUnfilteredCache = !!q && (unfilteredFilter.current !== filter || !!opts?.silent)
    const unfilteredFetch = needsUnfilteredCache
      ? fetch(`/api/cs-beta${unfilteredQs ? `?${unfilteredQs}` : ''}`).then(r => r.json()).catch(() => null)
      : Promise.resolve(null)
    return Promise.all([
      fetch(`/api/cs-beta${qs ? `?${qs}` : ''}`).then(r => r.json()),
      unfilteredFetch,
    ]).then(([d, unfiltered]) => {
      if (requestId !== listRequestId.current) return
      const rows = (d.threads ?? []) as ThreadRow[]
      setThreads(rows)
      if (!q) {
        setUnfilteredThreads(rows)
        unfilteredFilter.current = filter
      } else if (unfiltered?.threads) {
        setUnfilteredThreads(unfiltered.threads as ThreadRow[])
        unfilteredFilter.current = filter
      }
      setCounts(d.counts ?? {})
      setStats(d.stats ?? { reviewed: 0, approvalAsIsRate: null, averageConfidence: null })
      setMailbox(d.mailbox ?? null)
      loadedOnce.current = true
      loadedFilter.current = filter
    }).catch(() => {}).finally(() => {
      if (requestId !== listRequestId.current) return
      if (!opts?.silent) setLoading(false)
      setSearching(false)
    })
  }, [filter, debouncedSearch])
  const loadListRef = useRef(loadList)
  loadListRef.current = loadList

  const visibleThreads = useMemo(() => {
    const q = search.trim()
    if (!q) return debouncedSearch ? unfilteredThreads : threads
    if (q === debouncedSearch) return threads
    const local = unfilteredThreads.length ? unfilteredThreads : threads
    return local.filter(t => threadMatchesCsBetaSearch(t, q))
  }, [search, debouncedSearch, threads, unfilteredThreads])

  const loadGuidelines = useCallback(() => {
    return fetch('/api/cs-beta/guidelines').then(r => r.json()).then(d => setGuidelines(d.guidelines ?? [])).catch(() => {})
  }, [])

  const writeThreadParam = useCallback((id: string | null, mode: 'push' | 'replace') => {
    const url = new URL(window.location.href)
    if (id) url.searchParams.set('thread', id)
    else url.searchParams.delete('thread')
    const next = url.pathname + url.search
    if (mode === 'push') window.history.pushState({ csBetaThread: id }, '', next)
    else window.history.replaceState({ csBetaThread: id }, '', next)
  }, [])

  const openThread = useCallback((id: string) => {
    setSelectedId(id)
    writeThreadParam(id, 'push')
  }, [writeThreadParam])

  const closeThread = useCallback(() => {
    setSelectedId(null)
    if (window.history.state?.csBetaThread) window.history.back()
    else writeThreadParam(null, 'replace')
  }, [writeThreadParam])

  useEffect(() => {
    const filterChanged = loadedFilter.current !== filter
    loadList({ silent: loadedOnce.current && !filterChanged })
  }, [loadList, filter])
  useEffect(() => { loadGuidelines() }, [loadGuidelines])
  useEffect(() => {
    if (!resolvedAlertsHref) {
      setAlertCount(0)
      return
    }
    function loadCount() {
      fetch('/api/cs-beta/alerts/unarchived-count')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.count !== undefined) setAlertCount(d.count) })
        .catch(() => {})
    }
    loadCount()
    const interval = setInterval(loadCount, 60_000)
    window.addEventListener('cs-beta-alerts-changed', loadCount)
    return () => {
      clearInterval(interval)
      window.removeEventListener('cs-beta-alerts-changed', loadCount)
    }
  }, [resolvedAlertsHref])
  useRegisterMobileRefresh(async () => {
    await Promise.all([loadList({ silent: true }), loadGuidelines()])
  })
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('thread')
    if (id) setSelectedId(id)
    const onPop = () => {
      setSelectedId(new URLSearchParams(window.location.search).get('thread'))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  useEffect(() => () => {
    ingestTimers.current.forEach(id => window.clearTimeout(id))
    ingestTimers.current = []
  }, [])

  async function ingestNow() {
    if (ingestBusy) return
    setIngestBusy(true)
    setIngestError(null)
    setIngestNotice(null)
    try {
      const res = await fetch('/api/cs-beta/ingest-now', { method: 'POST' })
      const d = await res.json().catch(() => ({})) as { ok?: boolean; error?: string }
      if (!res.ok || !d.ok) {
        setIngestError(d.error || 'Could not trigger message ingest.')
        return
      }
      setIngestNotice('Ingestion triggered. New messages and drafts will appear shortly.')
      loadListRef.current({ silent: true })
      ingestTimers.current.forEach(id => window.clearTimeout(id))
      ingestTimers.current = [3000, 8000, 15000].map(ms =>
        window.setTimeout(() => loadListRef.current({ silent: true }), ms),
      )
    } catch {
      setIngestError('Could not trigger message ingest.')
    } finally {
      setIngestBusy(false)
    }
  }

  const mobileDetail = tab === 'threads' && !!selectedId

  return (
    <div className="min-w-0 max-w-full overflow-x-hidden">
      <div className={clsx('p-3 sm:p-4 space-y-3', mobileDetail && 'hidden lg:block')}>
        <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-start">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Sparkles size={18} className="text-amazon-blue shrink-0" /> MAXIMUS
            </h1>
            <p className="text-sm text-gray-500 mt-0.5 break-words">
              Maximus drafts Amazon buyer replies. Admins review them here. Approving a real thread sends the reply from the Maximus mailbox.
            </p>
            <span className={clsx('mt-2 inline-flex max-w-full lg:hidden text-[11px] px-2 py-1 rounded font-medium break-words', mailbox?.connected ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800')} title={mailbox?.reason ?? undefined}>
              {mailbox?.connected ? `Sends from ${mailbox.address}` : 'Mailbox not connected'}
            </span>
          </div>
          <div className="flex items-center gap-2 lg:ml-auto">
            <span className={clsx('hidden lg:inline-flex text-[11px] px-2 py-1 rounded font-medium', mailbox?.connected ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800')} title={mailbox?.reason ?? undefined}>
              {mailbox?.connected ? `Sends from ${mailbox.address}` : 'Mailbox not connected'}
            </span>
            <button
              type="button"
              onClick={() => setShowOutbound(true)}
              title="Start a new message to a buyer by order number"
              className={clsx('flex-1 lg:flex-none h-11 lg:h-8 px-3 lg:px-2.5 rounded-md border border-amazon-blue text-amazon-blue bg-white dark:bg-transparent text-sm lg:text-xs font-medium hover:bg-blue-50 dark:hover:bg-blue-900/20 inline-flex items-center justify-center gap-1.5', TOUCH_BTN)}
            >
              <MessageSquare size={16} /> Message a buyer
            </button>
            <button
              type="button"
              onClick={ingestNow}
              disabled={ingestBusy}
              className={clsx('flex-1 lg:flex-none h-11 lg:h-8 px-3 lg:px-2.5 rounded-md bg-amazon-blue text-white text-sm lg:text-xs font-medium hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-1.5', TOUCH_BTN)}
            >
              {ingestBusy ? <Loader2 size={16} className="animate-spin" /> : <Inbox size={16} />}
              {ingestBusy ? 'Ingesting…' : 'Ingest Messages'}
            </button>
            {showOutbound && (
              <CsBetaNewOutboundModal
                onClose={() => setShowOutbound(false)}
                onSent={(threadId) => { setShowOutbound(false); setSelectedId(threadId); writeThreadParam(threadId, 'push'); loadList() }}
              />
            )}
            <button
              type="button"
              onClick={() => { loadList(); loadGuidelines() }}
              className={clsx('h-11 w-11 lg:h-8 lg:w-8 shrink-0 rounded-md border border-gray-300 text-gray-600 hover:bg-gray-50 inline-flex items-center justify-center', TOUCH_BTN)}
              aria-label="Refresh threads"
              title="Refresh"
            >
              <RefreshCcw size={16} />
            </button>
            <Link
              href={phoneShell ? '/m/cs-beta/holdover' : '/cs-beta/holdover'}
              className={clsx('h-11 lg:h-8 px-3 lg:px-2.5 rounded-md border border-gray-300 text-sm lg:text-xs font-medium text-gray-700 hover:bg-gray-50 inline-flex items-center justify-center gap-1.5', TOUCH_BTN)}
            >
              <Settings size={14} />
              Holdover
            </Link>
            {resolvedAlertsHref && (
              <Link
                href={resolvedAlertsHref}
                className={clsx('relative h-11 lg:h-8 px-3 lg:px-2.5 rounded-md border border-gray-300 text-sm lg:text-xs font-medium text-gray-700 hover:bg-gray-50 inline-flex items-center justify-center gap-1.5', TOUCH_BTN)}
              >
                <Bell size={14} />
                Alerts
                {alertCount > 0 && (
                  <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
                    {alertCount > 99 ? '99+' : alertCount}
                  </span>
                )}
              </Link>
            )}
          </div>
        </div>

        {ingestNotice && (
          <div className="flex items-start gap-2 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800 break-words">
            <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0">{ingestNotice}</span>
          </div>
        )}
        {ingestError && (
          <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 break-words">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span className="min-w-0">{ingestError}</span>
          </div>
        )}

        <div className="grid grid-cols-4 gap-1.5 lg:gap-2">
          <Stat label="Threads" value={String(counts.ALL ?? 0)} />
          <Stat label="Reviewed" value={String(stats.reviewed)} />
          <Stat label="As-is" desktopLabel="Approved as-is" value={stats.approvalAsIsRate == null ? '—' : `${stats.approvalAsIsRate}%`} />
          <Stat label="Conf." desktopLabel="Avg confidence" value={stats.averageConfidence == null ? '—' : `${stats.averageConfidence}%`} />
        </div>

        <div className="flex gap-2">
          <button type="button" onClick={() => setTab('threads')} className={clsx('flex-1 lg:flex-none min-h-[44px] lg:min-h-0 px-3 lg:px-2.5 py-2 lg:py-1 rounded-md text-sm lg:text-xs font-medium', tab === 'threads' ? 'bg-amazon-blue text-white' : 'text-gray-500 bg-white lg:bg-transparent border border-gray-200 lg:border-0')}>Threads</button>
          <button type="button" onClick={() => setTab('guidelines')} className={clsx('flex-1 lg:flex-none min-h-[44px] lg:min-h-0 px-3 lg:px-2.5 py-2 lg:py-1 rounded-md text-sm lg:text-xs font-medium', tab === 'guidelines' ? 'bg-amazon-blue text-white' : 'text-gray-500 bg-white lg:bg-transparent border border-gray-200 lg:border-0')}>Guidelines</button>
        </div>
      </div>

      {tab === 'guidelines' ? (
        <div className="px-3 sm:px-4 pb-4">
          <GuidelinesPanel guidelines={guidelines} onChanged={loadGuidelines} />
        </div>
      ) : (
        <div className={clsx(
          'flex flex-col lg:flex-row min-w-0 min-h-0 lg:h-[calc(100vh-16rem)] lg:gap-4 lg:px-4 lg:pb-4',
          mobileDetail ? (phoneShell ? 'h-[calc(100dvh-3.75rem)]' : 'h-[calc(100dvh-3rem)]') : 'px-3 sm:px-4 pb-4',
        )}>
          <div className={clsx(
            'w-full lg:w-96 shrink-0 flex-col border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden bg-white dark:bg-gray-900 min-w-0',
            selectedId ? 'hidden lg:flex' : 'flex',
            'min-h-[50vh] lg:min-h-0 lg:h-full',
          )}>
            <div className="p-2 border-b border-gray-100 dark:border-gray-800">
              <label className="sr-only" htmlFor="cs-beta-thread-search">Search threads</label>
              <div className="relative">
                <Search size={16} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                <input
                  id="cs-beta-thread-search"
                  ref={searchInputRef}
                  type="search"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Escape' && search) {
                      e.preventDefault()
                      setSearch('')
                    }
                  }}
                  placeholder="Search name, order #, subject…"
                  enterKeyHint="search"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full h-11 lg:h-8 rounded-md border border-gray-300 dark:border-gray-600 dark:bg-gray-800 pl-8 pr-10 text-base lg:text-sm placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue/40 [&::-webkit-search-cancel-button]:hidden"
                />
                {(searching || (search.trim() && search.trim() !== debouncedSearch)) && (
                  <Loader2 size={14} className="absolute right-9 top-1/2 -translate-y-1/2 animate-spin text-gray-400" />
                )}
                {search && (
                  <button
                    type="button"
                    onClick={() => { setSearch(''); searchInputRef.current?.focus() }}
                    aria-label="Clear search"
                    className="absolute right-1 top-1/2 -translate-y-1/2 h-9 w-9 lg:h-7 lg:w-7 inline-flex items-center justify-center rounded-md text-gray-400 hover:text-gray-600"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>
            <div className="flex gap-1.5 p-2 border-b border-gray-100 dark:border-gray-800 overflow-x-auto no-scrollbar lg:flex-wrap">
              {(['ALL', 'NEEDS_REVIEW', 'APPROVED', 'SENT', 'REJECTED', 'SEND_FAILED', 'NO_RESPONSE_NEEDED'] as const).map(s => (
                <button key={s} type="button" onClick={() => { setFilter(s); setUnfilteredThreads([]); unfilteredFilter.current = null; setSelectedId(null); writeThreadParam(null, 'replace') }}
                  className={clsx(
                    'shrink-0 whitespace-nowrap min-h-[44px] lg:min-h-0 px-3 lg:px-2 py-2 lg:py-0.5 rounded-md lg:rounded text-xs lg:text-[11px] font-medium',
                    filter === s ? 'bg-amazon-blue text-white' : 'text-gray-500 hover:text-gray-700 bg-gray-50 lg:bg-transparent',
                  )}>
                  {s === 'ALL' ? 'All' : STATUS_LABEL[s]} <span className="opacity-70">{counts[s] ?? 0}</span>
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? <div className="p-6 text-center text-gray-400"><Loader2 className="animate-spin inline" size={16} /></div>
                : visibleThreads.length === 0 && search.trim() && (searching || search.trim() !== debouncedSearch)
                  ? <div className="p-6 text-center text-sm text-gray-400">Searching threads…</div>
                : visibleThreads.length === 0 && search.trim()
                  ? <div className="p-6 text-center text-sm text-gray-400">No threads match your search.</div>
                : visibleThreads.length === 0 ? <div className="p-6 text-center text-sm text-gray-400">No buyer threads yet. Maximus will post incoming messages here.</div>
                : visibleThreads.map(t => (
                  <ThreadListRow
                    key={t.id}
                    thread={t}
                    selected={selectedId === t.id}
                    onOpen={() => openThread(t.id)}
                  />
                ))}
            </div>
          </div>

          <div className={clsx(
            'flex-1 min-w-0 border-gray-200 dark:border-gray-700 overflow-hidden bg-white dark:bg-gray-900',
            selectedId ? 'flex flex-col' : 'hidden lg:flex lg:flex-col',
            'lg:border lg:rounded-lg min-h-0',
            mobileDetail ? 'h-full border-0 rounded-none' : 'border rounded-lg',
          )}>
            {selectedId
              ? <ThreadDetail key={selectedId} id={selectedId} isAdmin={isAdmin} onChanged={loadList} onBack={closeThread} />
              : <div className="h-full flex items-center justify-center text-sm text-gray-400 px-4 text-center">Select a thread to review the buyer conversation.</div>}
          </div>
        </div>
      )}
    </div>
  )
}

function ThreadListRow({
  thread: t,
  selected,
  onOpen,
}: {
  thread: ThreadRow
  selected: boolean
  onOpen: () => void
}) {
  const buyer = t.buyerName || t.buyerAlias
  const subject = t.subject?.trim() || '(No subject)'
  const rewriting = t.rewriteStatus === 'PENDING'
  // Flash "Rewriting Complete" for a few seconds when a rewrite finishes
  // (status goes PENDING → null/cleared on success).
  const [justDone, setJustDone] = useState(false)
  const prevRewrite = useRef(t.rewriteStatus)
  useEffect(() => {
    const was = prevRewrite.current
    prevRewrite.current = t.rewriteStatus
    if (was === 'PENDING' && t.rewriteStatus !== 'PENDING' && t.rewriteStatus !== 'FAILED') {
      setJustDone(true)
      const to = window.setTimeout(() => setJustDone(false), 6000)
      return () => window.clearTimeout(to)
    }
  }, [t.rewriteStatus])
  const messageType = t.messageType || classifyCsBetaMessageType({
    amazonOrderId: t.amazonOrderId,
    subject: t.subject,
    summary: t.summary,
  })
  const angry = t.angryCustomer ?? isCsBetaAngryCustomer(null, t.subject)

  return (
    <button
      type="button"
      onClick={onOpen}
      className={clsx(
        'w-full text-left px-3 py-2 min-h-[44px]',
        selected ? 'bg-indigo-50 dark:bg-indigo-900/20' : 'hover:bg-gray-50 dark:hover:bg-gray-800/60',
      )}
    >
      <div className="flex items-baseline gap-2 min-w-0">
        <span className="text-sm font-medium text-gray-900 dark:text-white truncate min-w-0">{buyer}</span>
        <span className="ml-auto shrink-0 text-[11px] text-gray-400 tabular-nums">{fmtDT(t.lastMessageAt)}</span>
      </div>
      <div className="mt-0.5 flex items-center gap-2 min-w-0">
        <span className="text-xs text-gray-600 dark:text-gray-300 truncate min-w-0">{subject}</span>
        {rewriting ? <RewritingBadge className="ml-auto" /> : justDone ? <RewritingCompleteBadge className="ml-auto" /> : null}
        <span className={clsx('shrink-0 text-[10px] px-1.5 py-0.5 rounded font-semibold', rewriting || justDone ? '' : 'ml-auto', STATUS_CLASS[t.status])}>
          {STATUS_LABEL[t.status]}
        </span>
      </div>
      <div className="mt-0.5 flex items-center gap-1.5 min-w-0 flex-wrap">
        {t.amazonOrderId && (
          <span className="text-[11px] font-mono text-gray-500 truncate min-w-0">{t.amazonOrderId}</span>
        )}
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold shrink-0">
          {csBetaMessageTypeLabel(messageType)}
        </span>
        {angry && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-600 text-white font-semibold shrink-0">Angry Customer</span>
        )}
        {t.isSample && <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 font-semibold shrink-0">SAMPLE</span>}
        {t.hasActiveEscalation && <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-800 font-semibold shrink-0">Escalated</span>}
        {t.adminOnly && <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300 font-semibold shrink-0"><Lock size={9} /> Admin Only</span>}
      </div>
    </button>
  )
}

/** "Rewriting…" pill with a pen that writes back and forth while Maximus rewrites. */
function RewritingBadge({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200 font-semibold shrink-0', className)}>
      <PenLine size={11} className="animate-pen-write" />
      Rewriting…
    </span>
  )
}

/** Green "Rewrite Complete" flag shown once a rewrite finishes. */
function RewritingCompleteBadge({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200 font-semibold shrink-0', className)}>
      <CheckCircle2 size={11} />
      Rewrite Complete
    </span>
  )
}

function Stat({ label, desktopLabel, value }: { label: string; desktopLabel?: string; value: string }) {
  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg px-1.5 py-1.5 lg:px-3 lg:py-2 bg-white dark:bg-gray-900 min-w-0">
      <div className="text-[9px] lg:text-[10px] uppercase tracking-wide text-gray-400 truncate">
        <span className="lg:hidden">{label}</span>
        <span className="hidden lg:inline">{desktopLabel ?? label}</span>
      </div>
      <div className="text-sm lg:text-lg font-semibold text-gray-900 dark:text-white truncate">{value}</div>
    </div>
  )
}

function ThreadDetail({ id, isAdmin, onChanged, onBack }: { id: string; isAdmin: boolean; onChanged: () => void; onBack: () => void }) {
  const [data, setData] = useState<{ thread: {
    id: string; amazonOrderId: string | null; buyerAlias: string; buyerName: string | null
    replyToAddress: string; subject: string | null; status: Status; summary: string | null
    proposedResponse: string | null; proposedResponseLanguage: string | null; proposedResponseEnglish: string | null
    confidence: number | null; confidenceReason: string | null
    approvedResponse: string | null; isSample: boolean; messages: Message[]; feedback: Feedback[]
    sendAttempts: SendAttempt[]; outboundAttachments: Attachment[]
    rewriteStatus: string | null; rewriteInstructions: string | null
    rewriteRequestedAt: string | null; rewriteError: string | null
    drafts: { id: string; proposedResponse: string; createdAt: string }[]
    activeEscalation: { id: string; note: string; escalatedByName: string; escalatedByEmail: string; createdAt: string } | null
    amazonNoResponseNeededUrl: string | null
    showProposedResponse?: boolean
    adminOnly?: boolean
    takenOverByLabel?: string | null
  }; orderContext: OrderContext; mailbox: MailboxStatus } | null>(null)
  const [loading, setLoading] = useState(true)
  const [decision, setDecision] = useState<Decision>('APPROVE_AS_IS')
  const [reason, setReason] = useState('')
  const [edited, setEdited] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [queued, setQueued] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadPct, setUploadPct] = useState(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [orderOpen, setOrderOpen] = useState(false)
  // Internal order opened in an overlay modal (blue Order ID in the sidebar).
  const [orderModalId, setOrderModalId] = useState<string | null>(null)
  const [rewriteOpen, setRewriteOpen] = useState(false)
  const [rewriteInstructions, setRewriteInstructions] = useState('')
  const [rewriteBusy, setRewriteBusy] = useState(false)
  const [rewriteError, setRewriteError] = useState<string | null>(null)
  const [rewriteNotice, setRewriteNotice] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const photoRef = useRef<HTMLInputElement>(null)
  const [escalateOpen, setEscalateOpen] = useState(false)
  const [escalateNote, setEscalateNote] = useState('')
  const [escalateBusy, setEscalateBusy] = useState(false)
  const [escalateError, setEscalateError] = useState<string | null>(null)
  const rewritePollRef = useRef<number | null>(null)
  const rewriteStartedAt = useRef<number>(0)
  const lastDraftId = useRef<string | null>(null)
  // Jump to the newest message when a thread is first opened (ThreadDetail is
  // keyed by thread id, so this runs once per open).
  const convoScrollRef = useRef<HTMLDivElement>(null)
  const didInitialScroll = useRef(false)
  const [showEnglish, setShowEnglish] = useState(false)
  const [englishText, setEnglishText] = useState<string | null>(null)
  const [englishFor, setEnglishFor] = useState<string | null>(null)
  const [translateBusy, setTranslateBusy] = useState(false)
  const [translateError, setTranslateError] = useState<string | null>(null)
  const [followUpOpen, setFollowUpOpen] = useState(false)
  const [followUpBody, setFollowUpBody] = useState('')
  const [followUpQueued, setFollowUpQueued] = useState<Attachment[]>([])
  const [followUpBusy, setFollowUpBusy] = useState(false)
  const [followUpError, setFollowUpError] = useState<string | null>(null)
  const [followUpUploading, setFollowUpUploading] = useState(false)
  const followUpFileRef = useRef<HTMLInputElement>(null)
  const followUpPhotoRef = useRef<HTMLInputElement>(null)
  const [noResponseBusy, setNoResponseBusy] = useState(false)
  const [noResponseNotice, setNoResponseNotice] = useState<string | null>(null)
  const [noResponseError, setNoResponseError] = useState<string | null>(null)
  const [takeoverBusy, setTakeoverBusy] = useState(false)
  const [returnLabelOpen, setReturnLabelOpen] = useState(false)

  const applyThread = useCallback((d: NonNullable<typeof data>, opts?: { syncEditor?: boolean }) => {
    setData(d)
    if (opts?.syncEditor !== false) setEdited(d.thread.proposedResponse ?? '')
    setQueued(d.thread.outboundAttachments ?? [])
    lastDraftId.current = d.thread.drafts?.[0]?.id ?? lastDraftId.current
    if (opts?.syncEditor !== false) {
      setShowEnglish(false)
      setEnglishText(d.thread.proposedResponseEnglish ?? null)
      setEnglishFor(d.thread.proposedResponse ?? null)
      setTranslateError(null)
    }
  }, [])

  const load = useCallback((opts?: { silent?: boolean; syncEditor?: boolean }) => {
    if (!opts?.silent) setLoading(true)
    return fetch(`/api/cs-beta/${id}`).then(r => r.json()).then(d => {
      if (!d.error) applyThread(d, { syncEditor: opts?.syncEditor })
    }).catch(() => {}).finally(() => { if (!opts?.silent) setLoading(false) })
  }, [id, applyThread])
  useEffect(() => { load() }, [load])
  useRegisterMobileRefresh(() => load({ silent: true, syncEditor: false }))

  // Once messages load for a freshly-opened thread, scroll to the latest (bottom).
  useEffect(() => {
    if (didInitialScroll.current) return
    const count = data?.thread.messages?.length ?? 0
    if (!count) return
    requestAnimationFrame(() => {
      const el = convoScrollRef.current
      if (el) { el.scrollTop = el.scrollHeight; didInitialScroll.current = true }
    })
  }, [data?.thread.messages?.length])

  const rewritePending = data?.thread.rewriteStatus === 'PENDING'

  useEffect(() => {
    if (!rewritePending) {
      if (rewritePollRef.current) {
        window.clearInterval(rewritePollRef.current)
        rewritePollRef.current = null
      }
      return
    }
    if (!rewriteStartedAt.current) rewriteStartedAt.current = Date.now()
    const tick = () => {
      fetch(`/api/cs-beta/${id}`).then(r => r.json()).then(d => {
        if (d.error) return
        const nextDraftId = d.thread.drafts?.[0]?.id ?? null
        const draftChanged = !!nextDraftId && nextDraftId !== lastDraftId.current
        const stillPending = d.thread.rewriteStatus === 'PENDING'
        applyThread(d, { syncEditor: draftChanged || !stillPending })
        if (!stillPending) {
          setRewriteBusy(false)
          if (d.thread.rewriteStatus === 'FAILED') {
            setRewriteError(d.thread.rewriteError || 'Maximus could not rewrite this response.')
          } else if (draftChanged || d.thread.proposedResponse) {
            setRewriteNotice('Rewrite Complete — Maximus posted a rewritten draft. Review it, edit it, or ask for another rewrite.')
            setRewriteOpen(false)
            setRewriteInstructions('')
          }
          onChanged()
        } else {
          const requestedAt = d.thread.rewriteRequestedAt ? new Date(d.thread.rewriteRequestedAt).getTime() : rewriteStartedAt.current
          if (requestedAt && Date.now() - requestedAt > REWRITE_POLL_TIMEOUT_MS) {
            setRewriteError('Maximus is taking longer than expected. You can wait, or send the rewrite request again.')
          }
        }
      }).catch(() => {})
    }
    tick()
    rewritePollRef.current = window.setInterval(tick, REWRITE_POLL_MS)
    return () => {
      if (rewritePollRef.current) {
        window.clearInterval(rewritePollRef.current)
        rewritePollRef.current = null
      }
    }
  }, [rewritePending, id, applyThread, onChanged])

  async function onPickFiles(list: FileList | null, source: 'files' | 'photos') {
    const picked = Array.from(list ?? [])
    if (!picked.length) return
    setUploading(true); setUploadPct(0); setUploadError(null)
    try {
      const files = await prepareOutboundFiles(picked)
      const nextTotal = queued.reduce((s, a) => s + a.size, 0) + files.reduce((s, f) => s + f.size, 0)
      if (nextTotal > OUTBOUND_MAX_TOTAL) {
        setUploadError('Attachments exceed the 10 MB total limit for Gmail and Amazon buyer messages.')
        return
      }
      const d = await uploadCsBetaFiles(id, files, setUploadPct)
      setQueued(d.attachments)
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'Upload failed')
    } finally {
      setUploading(false)
      if (source === 'photos' && photoRef.current) photoRef.current.value = ''
      if (source === 'files' && fileRef.current) fileRef.current.value = ''
    }
  }

  async function removeQueued(att: Attachment) {
    setUploadError(null)
    const res = await fetch(`/api/cs-beta/${id}/attachments`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: att.url, filename: att.filename }),
    })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) { setUploadError(d.error || 'Could not remove attachment'); return }
    setQueued(d.attachments ?? [])
  }

  // Maximus integration: attach a freshly-generated return label to the draft.
  async function attachLabelToDraft({ base64, format, trackingNumber }: { base64: string; format: string; trackingNumber: string }) {
    const isPdf = format.toLowerCase() === 'pdf'
    const mime = isPdf ? 'application/pdf' : `image/${format.toLowerCase()}`
    const ext = isPdf ? 'pdf' : format.toLowerCase()
    const file = base64ToFile(base64, `return-label-${trackingNumber}.${ext}`, mime)
    try {
      const d = await uploadCsBetaFiles(id, [file], () => {})
      setQueued(d.attachments)
      setReturnLabelOpen(false)
      toast.success(`Return label ${trackingNumber} attached to the response`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not attach the label')
    }
  }

  async function requestRewrite() {
    if (!rewriteInstructions.trim()) { setRewriteError('Tell Maximus how to rewrite this response.'); return }
    if (rewritePending || rewriteBusy) return
    setRewriteBusy(true); setRewriteError(null); setRewriteNotice(null)
    rewriteStartedAt.current = Date.now()
    lastDraftId.current = data?.thread.drafts?.[0]?.id ?? lastDraftId.current
    try {
      const res = await fetch(`/api/cs-beta/threads/${id}/rewrite`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instructions: rewriteInstructions.trim() }),
      })
      const d = await res.json().catch(() => ({})) as { ok?: boolean; error?: string }
      if (!res.ok || !d.ok) {
        setRewriteError(d.error || 'Could not ask Maximus to rewrite this response.')
        setRewriteBusy(false)
        load({ silent: true, syncEditor: false })
        return
      }
      const detailRes = await fetch(`/api/cs-beta/${id}`)
      const detail = await detailRes.json().catch(() => ({}))
      if (!detail.error) {
        const stillPending = detail.thread?.rewriteStatus === 'PENDING'
        applyThread(detail, { syncEditor: !stillPending })
        if (!stillPending) {
          setRewriteBusy(false)
          setRewriteNotice('Rewrite Complete — Maximus posted a rewritten draft. Review it, edit it, or ask for another rewrite.')
          setRewriteOpen(false)
          setRewriteInstructions('')
        }
      }
      onChanged()
    } catch {
      setRewriteError('Could not ask Maximus to rewrite this response.')
      setRewriteBusy(false)
    }
  }

  function translationSource(): string {
    if (decision === 'EDIT_AND_APPROVE' && edited.trim()) return edited.trim()
    return (data?.thread.proposedResponse ?? '').trim()
  }

  async function toggleEnglishView() {
    if (showEnglish) { setShowEnglish(false); return }
    const source = translationSource()
    if (!source) return
    if (englishText && englishFor === source) {
      setShowEnglish(true)
      setTranslateError(null)
      return
    }
    const savedEnglish = data?.thread.proposedResponseEnglish?.trim()
    if (savedEnglish && source === (data?.thread.proposedResponse ?? '').trim()) {
      setEnglishText(savedEnglish)
      setEnglishFor(source)
      setShowEnglish(true)
      setTranslateError(null)
      return
    }
    setTranslateBusy(true); setTranslateError(null)
    try {
      const res = await fetch(`/api/cs-beta/threads/${id}/translate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(source === (data?.thread.proposedResponse ?? '').trim() ? {} : { text: source }),
      })
      const d = await res.json().catch(() => ({})) as {
        ok?: boolean; error?: string; english?: string
        proposedResponseEnglish?: string | null; proposedResponseLanguage?: string | null
      }
      if (!res.ok || !d.english) {
        setTranslateError(d.error || 'Could not translate this response.')
        return
      }
      setEnglishText(d.english)
      setEnglishFor(source)
      setShowEnglish(true)
      if (d.proposedResponseEnglish && data) {
        setData({
          ...data,
          thread: {
            ...data.thread,
            proposedResponseEnglish: d.proposedResponseEnglish,
            proposedResponseLanguage: d.proposedResponseLanguage ?? data.thread.proposedResponseLanguage,
          },
        })
      }
    } catch {
      setTranslateError('Could not translate this response.')
    } finally {
      setTranslateBusy(false)
    }
  }

  async function submit() {
    if (rewritePending) { setError('Wait for Maximus to finish rewriting before approving.'); return }
    if (!reason.trim()) { setError('Please say why.'); return }
    if (uploading) { setError('Wait for attachments to finish uploading.'); return }
    setSaving(true); setError(null)
    try {
      const res = await fetch(`/api/cs-beta/${id}/feedback`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reason: reason.trim(), editedResponse: decision === 'EDIT_AND_APPROVE' ? edited : undefined }),
      })
      const d = await res.json()
      if (!res.ok) { setError(d.error || 'Could not save feedback'); return }
      if (d.sent === false && d.error) setError(d.error)
      else setReason('')
      load(); onChanged()
    } finally { setSaving(false) }
  }

  async function onPickFollowUpFiles(list: FileList | null, source: 'files' | 'photos') {
    const picked = Array.from(list ?? [])
    if (!picked.length) return
    setFollowUpUploading(true); setFollowUpError(null)
    try {
      const files = await prepareOutboundFiles(picked)
      const nextTotal = followUpQueued.reduce((s, a) => s + a.size, 0) + files.reduce((s, f) => s + f.size, 0)
      if (nextTotal > OUTBOUND_MAX_TOTAL) {
        setFollowUpError('Attachments exceed the 10 MB total limit for Gmail and Amazon buyer messages.')
        return
      }
      const d = await uploadCsBetaFiles(id, files, () => {}, 'follow-up-attachments', followUpQueued)
      setFollowUpQueued(d.attachments)
    } catch (e) {
      setFollowUpError(e instanceof Error ? e.message : 'Upload failed')
    } finally {
      setFollowUpUploading(false)
      if (source === 'photos' && followUpPhotoRef.current) followUpPhotoRef.current.value = ''
      if (source === 'files' && followUpFileRef.current) followUpFileRef.current.value = ''
    }
  }

  async function sendFollowUp() {
    if (!followUpBody.trim()) { setFollowUpError('Write a message before sending.'); return }
    if (followUpUploading) { setFollowUpError('Wait for attachments to finish uploading.'); return }
    setFollowUpBusy(true); setFollowUpError(null)
    try {
      const res = await fetch(`/api/cs-beta/${id}/send-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: followUpBody.trim(), attachments: followUpQueued }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setFollowUpError(d.error || 'Could not send this message'); return }
      setFollowUpOpen(false)
      setFollowUpBody('')
      setFollowUpQueued([])
      if (d.thread) applyThread(d, { syncEditor: false })
      else load({ silent: true, syncEditor: false })
      onChanged()
    } finally {
      setFollowUpBusy(false)
    }
  }

  function markNoResponseNeeded() {
    const amazonUrl = data?.thread.amazonNoResponseNeededUrl
      ?? latestAmazonNoResponseNeededUrl(data?.thread.messages)
      ?? null
    // Open Amazon synchronously so iOS Safari and desktop browsers do not block the tab.
    if (amazonUrl) window.open(amazonUrl, '_blank', 'noopener,noreferrer')
    setNoResponseBusy(true)
    setNoResponseError(null)
    setNoResponseNotice(null)
    fetch(`/api/cs-beta/${id}/no-response-needed`, { method: 'POST' })
      .then(async res => {
        const d = await res.json().catch(() => ({}))
        if (!res.ok) {
          setNoResponseError(d.error || 'Could not mark this thread as No Response Needed')
          return
        }
        if (d.thread) applyThread(d, { syncEditor: false })
        else load({ silent: true, syncEditor: false })
        setNoResponseNotice(amazonUrl
          ? 'Marked as No Response Needed. Amazon Resolve Case opened in a new tab.'
          : 'Marked as No Response Needed in MAXIMUS. No Amazon Resolve Case link was found on the email.')
        onChanged()
      })
      .catch(() => setNoResponseError('Could not mark this thread as No Response Needed'))
      .finally(() => setNoResponseBusy(false))
  }

  async function submitEscalation() {
    const parsed = parseEscalationNote(escalateNote)
    if (!parsed.ok) {
      setEscalateError(parsed.error)
      return
    }
    setEscalateBusy(true)
    setEscalateError(null)
    try {
      const res = await fetch(`/api/cs-beta/${id}/escalate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: parsed.note }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        setEscalateError(d.error || 'Could not escalate this thread')
        if (res.status === 409) load({ silent: true, syncEditor: false })
        return
      }
      setEscalateOpen(false)
      setEscalateNote('')
      window.dispatchEvent(new Event('cs-beta-alerts-changed'))
      load({ silent: true, syncEditor: false })
      onChanged()
    } finally {
      setEscalateBusy(false)
    }
  }

  async function toggleTakeover(active: boolean) {
    setTakeoverBusy(true)
    try {
      const res = await fetch(`/api/cs-beta/${id}/takeover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active }),
      })
      if (!res.ok) return
      load({ silent: true, syncEditor: false })
      onChanged()
    } finally {
      setTakeoverBusy(false)
    }
  }

  if (loading || !data) return <div className="h-full flex items-center justify-center text-gray-400"><Loader2 className="animate-spin" size={18} /></div>
  const t = data.thread
  const adminOnly = t.adminOnly ?? false
  const respondLocked = adminOnly && !isAdmin   // non-admins cannot respond while under takeover
  const o = data.orderContext
  const buyerLabel = t.buyerName || t.buyerAlias
  const amazonNoResponseNeededUrl = t.amazonNoResponseNeededUrl ?? latestAmazonNoResponseNeededUrl(t.messages)
  const showProposedResponse = t.showProposedResponse ?? csBetaShouldShowProposedResponse(t)

  return (
    <div className="h-full flex flex-col min-w-0">
      <div className="lg:hidden sticky top-0 z-20 shrink-0 bg-white dark:bg-gray-900 border-b border-gray-100 dark:border-gray-800 px-1.5 py-1.5">
        <div className="flex items-center gap-1 min-w-0">
          <button type="button" onClick={onBack} className="h-11 w-11 shrink-0 inline-flex items-center justify-center rounded-md text-gray-700 dark:text-gray-200 active:bg-gray-100" aria-label="Back to threads">
            <ChevronLeft size={22} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-sm font-semibold text-gray-900 dark:text-white truncate">{buyerLabel}</span>
              <span className={clsx('shrink-0 text-[10px] px-1.5 py-0.5 rounded font-semibold', STATUS_CLASS[t.status])}>{STATUS_LABEL[t.status]}</span>
              {adminOnly && <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300 font-semibold"><Lock size={9} /> Admin Only</span>}
            </div>
            <div className="text-[11px] font-mono text-gray-500 break-all">{t.amazonOrderId ?? 'No order number'}</div>
          </div>
        </div>
      </div>

      <div className="hidden lg:flex px-4 py-2.5 border-b border-gray-100 dark:border-gray-800 items-center gap-2 min-w-0">
        {t.isSample && <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 font-semibold shrink-0">SAMPLE</span>}
        {t.amazonOrderId ? (
          <a
            href={`https://sellercentral.amazon.com/orders-v3/order/${t.amazonOrderId}`}
            target="_blank" rel="noopener noreferrer"
            title="Open this order on Amazon Seller Central"
            className="group inline-flex items-center gap-1 text-sm font-bold font-mono text-gray-900 dark:text-white hover:text-amazon-orange min-w-0"
          >
            <span className="break-all">{t.amazonOrderId}</span>
            <ExternalLink size={12} className="opacity-0 group-hover:opacity-100 text-gray-400 shrink-0" />
          </a>
        ) : (
          <span className="text-sm font-bold font-mono text-gray-900 dark:text-white">No order number</span>
        )}
        <span className={clsx('text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0', STATUS_CLASS[t.status])}>{STATUS_LABEL[t.status]}</span>
        {adminOnly && (
          <span
            title={t.takenOverByLabel ? `Admin takeover by ${t.takenOverByLabel} — only an admin can respond to this buyer` : 'Admin takeover — only an admin can respond to this buyer'}
            className="shrink-0 inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-300 font-semibold"
          >
            <Lock size={10} /> Admin Only
          </span>
        )}
        <span className="text-xs text-gray-500 truncate min-w-0">{buyerLabel}</span>

        <div className="ml-auto flex items-center gap-2 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => toggleTakeover(!adminOnly)}
              disabled={takeoverBusy}
              title={adminOnly ? 'Release the admin takeover so CS agents can respond again' : 'Take over all communication with this buyer — locks non-admins from responding, now and on future messages'}
              className={clsx(
                'shrink-0 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border text-xs font-medium disabled:opacity-50',
                adminOnly
                  ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-500/10 dark:text-amber-300'
                  : 'border-gray-300 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800',
              )}
            >
              {takeoverBusy ? <Loader2 size={13} className="animate-spin" /> : adminOnly ? <LockOpen size={13} /> : <Lock size={13} />}
              {adminOnly ? 'Release Takeover' : 'Admin Takeover'}
            </button>
          )}
          {!respondLocked && (
            <button
              type="button"
              onClick={() => { setFollowUpOpen(true); setFollowUpError(null) }}
              className="shrink-0 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-amazon-blue text-amazon-blue text-xs font-medium hover:bg-indigo-50"
            >
              <Send size={13} /> Send a Message
            </button>
          )}
          <button
            type="button"
            onClick={() => setReturnLabelOpen(true)}
            className="shrink-0 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-violet-300 text-violet-800 text-xs font-medium hover:bg-violet-50"
          >
            <Package size={13} /> Create Return Label
          </button>
          {!t.activeEscalation && (
            <button
              type="button"
              onClick={() => { setEscalateOpen(true); setEscalateError(null) }}
              className="shrink-0 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-red-200 text-red-700 text-xs font-medium hover:bg-red-50"
            >
              <AlertTriangle size={13} /> Escalate to Admin
            </button>
          )}
          {t.status === 'NEEDS_REVIEW' && !respondLocked && (
            <button
              type="button"
              onClick={markNoResponseNeeded}
              disabled={noResponseBusy}
              className="shrink-0 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-slate-400 bg-slate-50 text-slate-800 text-xs font-medium hover:bg-slate-100 disabled:opacity-50"
            >
              {noResponseBusy ? <Loader2 size={13} className="animate-spin" /> : <Ban size={13} />}
              No Response Needed
            </button>
          )}
        </div>
      </div>

      {respondLocked && (
        <div className="shrink-0 flex items-center gap-2 px-4 py-2 bg-amber-50 dark:bg-amber-500/10 border-b border-amber-200 dark:border-amber-500/20 text-xs text-amber-800 dark:text-amber-300">
          <Lock size={13} className="shrink-0" />
          <span>An admin has taken over communication with this buyer{t.takenOverByLabel ? ` (${t.takenOverByLabel})` : ''}. You can read the conversation, but responding is locked until the takeover is released.</span>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        <div ref={convoScrollRef} className="flex-1 min-w-0 overflow-y-auto p-3 lg:p-4 space-y-3 lg:space-y-4">
          {t.isSample && (
            <div className="text-xs rounded-md bg-purple-50 text-purple-800 px-3 py-2 break-words">
              SAMPLE data for UI review. This is not a real buyer conversation and will never be emailed.
            </div>
          )}

          {noResponseNotice && (
            <div className="text-xs rounded-md bg-slate-100 text-slate-800 px-3 py-2 break-words">
              {noResponseNotice}
            </div>
          )}
          {noResponseError && (
            <div className="text-xs rounded-md bg-red-50 text-red-800 px-3 py-2 break-words">
              {noResponseError}
            </div>
          )}

          {t.activeEscalation && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 break-words space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={14} className="shrink-0" /> Escalated to admin
              </div>
              <p className="whitespace-pre-wrap">{t.activeEscalation.note}</p>
              <p className="text-[11px] text-red-700">
                {t.activeEscalation.escalatedByName} · {fmtDT(t.activeEscalation.createdAt)}
              </p>
            </div>
          )}

          <div className="lg:hidden space-y-2">
            {isAdmin && (
              <button
                type="button"
                onClick={() => toggleTakeover(!adminOnly)}
                disabled={takeoverBusy}
                className={clsx(
                  'w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-md border text-sm font-medium disabled:opacity-50',
                  adminOnly ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-gray-300 text-gray-700',
                )}
              >
                {takeoverBusy ? <Loader2 size={14} className="animate-spin" /> : adminOnly ? <LockOpen size={14} /> : <Lock size={14} />}
                {adminOnly ? 'Release Takeover' : 'Admin Takeover'}
              </button>
            )}
            {!respondLocked && (
              <button
                type="button"
                onClick={() => { setFollowUpOpen(true); setFollowUpError(null) }}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-md border border-amazon-blue text-amazon-blue text-sm font-medium"
              >
                <Send size={14} /> Send a Message
              </button>
            )}
            {!t.activeEscalation && (
              <button
                type="button"
                onClick={() => { setEscalateOpen(true); setEscalateError(null) }}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-md border border-red-200 text-red-700 text-sm font-medium"
              >
                <AlertTriangle size={14} /> Escalate to Admin
              </button>
            )}
            {t.status === 'NEEDS_REVIEW' && !respondLocked && (
              <button
                type="button"
                onClick={markNoResponseNeeded}
                disabled={noResponseBusy}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-400 bg-slate-50 text-slate-800 text-sm font-medium disabled:opacity-50"
              >
                {noResponseBusy ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}
                No Response Needed
              </button>
            )}
          </div>

          <section className="lg:hidden rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/40 overflow-hidden">
            <button
              type="button"
              onClick={() => setOrderOpen(v => !v)}
              className="w-full min-h-[44px] px-3 py-2.5 flex items-center gap-2 text-left"
              aria-expanded={orderOpen}
            >
              <Package size={14} className="text-gray-500 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-gray-800 dark:text-gray-100">Order Context</div>
                <div className="text-[11px] text-gray-500 break-words">{orderContextSummary(o)}</div>
              </div>
              <ChevronDown size={16} className={clsx('text-gray-400 shrink-0 transition-transform', orderOpen && 'rotate-180')} />
            </button>
            {orderOpen && (
              <div className="px-3 pb-3">
                <OrderContextBody o={o} onOpenOrder={setOrderModalId} />
              </div>
            )}
          </section>

          <section className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/40 overflow-hidden">
            <h2 className="flex items-center gap-2 px-3.5 py-2.5 border-b border-gray-100 dark:border-gray-800 text-sm font-bold text-gray-800 dark:text-gray-100">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-indigo-100 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-300"><MessageSquare size={14} /></span>
              Buyer Thread
            </h2>
            <div className="space-y-2 p-3 lg:p-3.5">
              {t.messages.map(m => (
                <div key={m.id} className={clsx('flex min-w-0', m.direction === 'OUTBOUND' ? 'justify-end' : 'justify-start')}>
                  <div className={clsx('max-w-[92%] lg:max-w-[85%] min-w-0 rounded-lg px-3 py-2', m.direction === 'OUTBOUND' ? 'bg-indigo-50 dark:bg-indigo-900/30' : 'bg-gray-100 dark:bg-gray-800')}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-gray-500 mb-0.5">
                      <span className="font-semibold text-gray-700 dark:text-gray-300 break-all">{m.direction === 'OUTBOUND' ? 'Seller reply' : m.sender}</span>
                      {m.kind === 'HOLDOVER' && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">Auto holdover reply</span>
                      )}
                      {m.kind === 'FOLLOW_UP' && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold">Follow-up</span>
                      )}
                      <span className="shrink-0">{fmtDT(m.receivedAt)}</span>
                    </div>
                    {m.direction === 'INBOUND'
                      ? <CsBetaBuyerMessage bodyText={m.bodyText} />
                      : <p className="text-sm lg:text-xs text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">{m.bodyText}</p>}
                    <Thumbs attachments={m.attachments} />
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900/40 overflow-hidden">
            <h2 className="flex items-center gap-2 px-3.5 py-2.5 border-b border-gray-100 dark:border-gray-800 text-sm font-bold text-gray-800 dark:text-gray-100">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300"><FileText size={14} /></span>
              Inquiry Summary
            </h2>
            <p className="px-3.5 py-3 text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">{t.summary || 'Maximus has not posted a summary yet.'}</p>
          </section>

          {showProposedResponse && (
          <section className="rounded-xl border border-violet-200 dark:border-violet-800/60 bg-white dark:bg-gray-900/40 overflow-hidden ring-1 ring-violet-100 dark:ring-violet-900/30">
            <h2 className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 border-b border-violet-100 dark:border-violet-900/40 text-sm font-bold text-gray-800 dark:text-gray-100 bg-violet-50/60 dark:bg-violet-900/10">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-violet-100 text-violet-600 dark:bg-violet-900/40 dark:text-violet-300"><Sparkles size={14} /></span>
              Maximus&rsquo; Proposed Response
              {(rewritePending || rewriteBusy) && <RewritingBadge />}
              {!rewritePending && !rewriteBusy && rewriteNotice && <RewritingCompleteBadge />}
              {t.confidence != null && (
                <span className={clsx('ml-auto text-[10px] px-1.5 py-0.5 rounded-full font-semibold', t.confidence >= 80 ? 'bg-green-100 text-green-800' : t.confidence >= 60 ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-800')}>
                  {t.confidence}% confidence
                </span>
              )}
            </h2>
            <div className="px-3.5 py-3 space-y-3">
              {t.confidenceReason && <p className="text-[11px] text-gray-500 break-words">{t.confidenceReason}</p>}
              {(rewritePending || rewriteBusy) && (
                <div className="flex items-start gap-2 rounded-md border border-violet-200 bg-violet-50 dark:bg-violet-900/20 dark:border-violet-800/60 px-3 py-2 text-xs text-violet-900 dark:text-violet-200 break-words">
                  <PenLine size={14} className="mt-0.5 shrink-0 animate-pen-write text-violet-600 dark:text-violet-300" />
                  <span className="min-w-0">Maximus is rewriting this response. The updated draft will appear here automatically.</span>
                </div>
              )}
              {rewriteNotice && !rewritePending && (
                <div className="flex items-start gap-2 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800 break-words">
                  <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
                  <span className="min-w-0">{rewriteNotice}</span>
                </div>
              )}
              {(() => {
                const offerTranslate = shouldOfferCsBetaEnglishTranslate({
                  proposedResponse: translationSource() || t.proposedResponse,
                  proposedResponseLanguage: t.proposedResponseLanguage,
                  proposedResponseEnglish: t.proposedResponseEnglish,
                })
                const languageName = resolveCsBetaResponseLanguage({
                  proposedResponse: t.proposedResponse,
                  proposedResponseLanguage: t.proposedResponseLanguage,
                }).name
                const preview = showEnglish && englishText ? englishText : (t.proposedResponse || 'No proposed response yet.')
                return (
                  <div className="space-y-2 min-w-0">
                    {offerTranslate && (
                      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
                        <button
                          type="button"
                          onClick={toggleEnglishView}
                          disabled={translateBusy || rewritePending}
                          className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 lg:px-2.5 rounded-md border border-sky-300 text-sm lg:text-xs font-medium text-sky-800 hover:bg-sky-50 disabled:opacity-50"
                        >
                          {translateBusy ? <Loader2 size={14} className="animate-spin" /> : <Languages size={14} />}
                          {showEnglish ? 'Show original' : 'Translate to English'}
                        </button>
                        {showEnglish && (
                          <span className="text-[11px] text-sky-800 bg-sky-50 border border-sky-100 rounded-md px-2 py-1 break-words">
                            {englishViewCaption(languageName)}
                          </span>
                        )}
                      </div>
                    )}
                    {translateError && <p className="text-xs text-red-600 break-words">{translateError}</p>}
                    <p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">{preview}</p>
                  </div>
                )
              })()}
              {t.approvedResponse && t.approvedResponse !== t.proposedResponse && (
                <div className="text-xs text-gray-600 break-words"><span className="font-semibold">Approved text:</span> {t.approvedResponse}</div>
              )}
              {t.status !== 'SENT' && t.proposedResponse && (
                <div className="space-y-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => { setRewriteOpen(v => !v); setRewriteError(null) }}
                    disabled={rewritePending || rewriteBusy}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 lg:px-2.5 rounded-md border border-violet-300 text-sm lg:text-xs font-medium text-violet-800 hover:bg-violet-50 disabled:opacity-50"
                  >
                    <Sparkles size={14} /> Ask Maximus to rewrite
                  </button>
                  {rewriteOpen && !rewritePending && (
                    <div className="space-y-2">
                      <textarea
                        value={rewriteInstructions}
                        onChange={e => setRewriteInstructions(e.target.value)}
                        rows={3}
                        placeholder='Tell Maximus how to rewrite it, e.g. "make it shorter" or "offer a $25 partial refund"'
                        className={FIELD}
                      />
                      <button
                        type="button"
                        onClick={requestRewrite}
                        disabled={rewriteBusy || rewritePending}
                        className="w-full sm:w-auto min-h-[44px] lg:h-8 lg:min-h-0 px-3 rounded-md bg-amazon-blue text-white text-sm lg:text-xs font-medium hover:bg-blue-700 disabled:opacity-50"
                      >
                        {rewriteBusy ? <Loader2 size={13} className="animate-spin inline" /> : 'Send rewrite request'}
                      </button>
                    </div>
                  )}
                  {(rewriteError || t.rewriteError) && !rewritePending && (
                    <p className="text-xs text-red-600 break-words">{rewriteError || t.rewriteError}</p>
                  )}
                  {rewriteError && rewritePending && (
                    <p className="text-xs text-amber-700 break-words">{rewriteError}</p>
                  )}
                </div>
              )}
            </div>
          </section>
          )}

          <section className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-white dark:bg-gray-900/40 ring-1 ring-amber-100 dark:ring-amber-900/30 p-3 lg:p-3.5 space-y-2.5">
            <h2 className="flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-100">
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-300"><Shield size={14} /></span>
              Administrator Feedback
            </h2>
            {showProposedResponse && t.status === 'NEEDS_REVIEW' && !respondLocked && (
              <button
                type="button"
                onClick={markNoResponseNeeded}
                disabled={noResponseBusy}
                className="w-full lg:w-auto min-h-[44px] lg:h-8 lg:min-h-0 inline-flex items-center justify-center gap-1.5 px-3 lg:px-2.5 rounded-md border border-slate-400 bg-slate-50 text-slate-800 text-sm lg:text-xs font-medium hover:bg-slate-100 disabled:opacity-50"
              >
                {noResponseBusy ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}
                No Response Needed
              </button>
            )}
            {respondLocked && (
              <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5"><Lock size={12} /> Responding is locked while this buyer is under admin takeover.</p>
            )}
            {showProposedResponse && !respondLocked && (
            <>
            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 text-sm lg:text-xs">
              {([
                ['APPROVE_AS_IS', 'Good as-is', CheckCircle2],
                ['EDIT_AND_APPROVE', 'Edit and approve', RefreshCcw],
                ['REJECT', 'Reject', XCircle],
              ] as const).map(([value, label, Icon]) => (
                <button key={value} type="button" onClick={() => setDecision(value)}
                  className={clsx(
                    'inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:min-h-0 px-3 lg:px-2.5 py-2 lg:py-1 rounded-md border w-full sm:w-auto',
                    decision === value ? 'border-amazon-blue bg-indigo-50 text-amazon-blue' : 'border-gray-300 text-gray-600',
                  )}>
                  <Icon size={14} /> {label}
                </button>
              ))}
            </div>
            {decision === 'EDIT_AND_APPROVE' && (
              <textarea value={edited} onChange={e => setEdited(e.target.value)} rows={5}
                className={FIELD} disabled={rewritePending} />
            )}
            {t.status !== 'SENT' && decision !== 'REJECT' && (
              <div className="rounded-md border border-dashed border-gray-300 dark:border-gray-600 px-2.5 py-2 space-y-2 min-w-0">
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
                  <button type="button" onClick={() => photoRef.current?.click()} disabled={uploading || saving || rewritePending}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 lg:px-2.5 rounded-md border border-gray-300 text-sm lg:text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                    {uploading ? <Loader2 size={14} className="animate-spin" /> : <ImageIcon size={14} />}
                    Add photos
                  </button>
                  <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || saving || rewritePending}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] lg:h-8 lg:min-h-0 px-3 lg:px-2.5 rounded-md border border-gray-300 text-sm lg:text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                    {uploading ? <Loader2 size={14} className="animate-spin" /> : <Paperclip size={14} />}
                    Attach files
                  </button>
                  <span className="text-[11px] text-gray-400 break-words">Photos, PDF, PNG, JPG, GIF, TXT, DOCX · 10 MB total</span>
                </div>
                <input
                  ref={photoRef}
                  type="file"
                  multiple
                  accept={OUTBOUND_PHOTO_ACCEPT}
                  className={FILE_INPUT_HIDDEN}
                  onChange={e => onPickFiles(e.target.files, 'photos')}
                />
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  accept={OUTBOUND_ACCEPT}
                  className={FILE_INPUT_HIDDEN}
                  onChange={e => onPickFiles(e.target.files, 'files')}
                />
                {uploading && (
                  <div className="space-y-1">
                    <div className="h-1.5 rounded bg-gray-100 overflow-hidden">
                      <div className="h-full bg-amazon-blue transition-all" style={{ width: `${uploadPct}%` }} />
                    </div>
                    <p className="text-[11px] text-gray-500">Uploading… {uploadPct}%</p>
                  </div>
                )}
                {queued.length > 0 && (
                  <ul className="space-y-1">
                    {queued.map((a, i) => (
                      <li key={`${a.url ?? a.filename}-${i}`} className="flex items-center gap-2 text-xs lg:text-[11px] text-gray-700 dark:text-gray-300 min-w-0">
                        <Paperclip size={12} className="text-gray-400 shrink-0" />
                        <span className="truncate min-w-0">{a.filename}</span>
                        <span className="text-gray-400 shrink-0">{fmtSize(a.size)}</span>
                        <button type="button" onClick={() => removeQueued(a)} disabled={uploading || saving}
                          className="ml-auto h-11 w-11 lg:h-auto lg:w-auto shrink-0 inline-flex items-center justify-center text-gray-400 hover:text-red-500" title={`Remove ${a.filename}`} aria-label={`Remove ${a.filename}`}>
                          <X size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {uploadError && <p className="text-xs text-red-600 break-words">{uploadError}</p>}
              </div>
            )}
            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} placeholder="Why is this the right call?"
              className={FIELD} />
            {error && <p className="text-xs text-red-600 break-words">{error}</p>}
            <button type="button" onClick={submit} disabled={saving || uploading || rewritePending} className="w-full lg:w-auto min-h-[44px] lg:h-8 lg:min-h-0 px-3 rounded-md bg-amazon-blue text-white text-sm lg:text-xs font-medium hover:bg-blue-700 disabled:opacity-50">
              {saving ? <Loader2 size={13} className="animate-spin inline" /> : 'Save feedback'}
            </button>
            <p className="text-[11px] text-gray-400 break-words">
              {t.isSample
                ? 'Approving a SAMPLE thread records feedback and does not email anyone.'
                : 'Approving sends the approved text to the buyer from the Maximus mailbox.'}
              {showEnglish ? ' The English view is only a preview; the buyer still receives the original-language reply.' : ''}
            </p>
            {(t.status === 'SEND_FAILED' || (t.status === 'APPROVED' && !t.isSample)) && !respondLocked && (
              <div className={clsx(
                'rounded-md px-2.5 py-2 text-xs space-y-1 break-words',
                t.status === 'SEND_FAILED' ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-900',
              )}>
                <div className="font-semibold">{t.status === 'SEND_FAILED' ? 'Send failed' : 'Approved reply not sent yet'}</div>
                <div>
                  {t.sendAttempts.find(a => a.status === 'FAILED' || a.status === 'BLOCKED')?.error
                    || data.mailbox.reason
                    || 'The approved reply was not sent.'}
                </div>
                {queued.length > 0 && (
                  <div className="text-[11px] break-words">Queued attachments will be included on retry: {queued.map(a => a.filename).join(', ')}</div>
                )}
                {!t.isSample && (
                  <button type="button" onClick={async () => {
                    setSaving(true); setError(null)
                    try {
                      const res = await fetch(`/api/cs-beta/${id}/send`, { method: 'POST' })
                      const d = await res.json()
                      if (!res.ok) setError(d.error || 'Send failed')
                      load(); onChanged()
                    } finally { setSaving(false) }
                  }} className={clsx(
                    'w-full lg:w-auto min-h-[44px] lg:h-7 lg:min-h-0 px-3 lg:px-2 rounded-md border text-sm lg:text-xs font-medium',
                    t.status === 'SEND_FAILED' ? 'border-red-300' : 'border-blue-300',
                  )}>{t.status === 'SEND_FAILED' ? 'Retry send' : 'Send approved reply'}</button>
                )}
              </div>
            )}
            </>
            )}
            {t.status === 'SENT' && <p className="text-xs text-green-700">Approved reply sent to the buyer.</p>}
            {t.status === 'NO_RESPONSE_NEEDED' && (
              <div className="rounded-md bg-slate-100 text-slate-800 px-2.5 py-2 text-xs space-y-1 break-words">
                <div className="font-semibold">No Response Needed</div>
                <p>This thread was cleared without sending a buyer reply.</p>
                {amazonNoResponseNeededUrl && (
                  <a
                    href={amazonNoResponseNeededUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-amazon-blue font-medium hover:underline"
                  >
                    Open Amazon Resolve Case <ExternalLink size={12} />
                  </a>
                )}
              </div>
            )}
            {t.feedback.length > 0 && (
              <div className="pt-2 border-t border-gray-100 dark:border-gray-800 space-y-2">
                {t.feedback.map(f => (
                  <div key={f.id} className="text-xs break-words">
                    <div className="font-medium text-gray-700 dark:text-gray-300">{f.decision.replaceAll('_', ' ')} · {f.reviewerName} · {fmtDT(f.createdAt)}</div>
                    <div className="text-gray-500">{f.reason}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="hidden lg:block w-80 shrink-0 border-l border-gray-100 dark:border-gray-800 overflow-y-auto p-3 text-xs space-y-2 bg-gray-50/50 dark:bg-gray-900/40">
          <OrderContextBody o={o} onOpenOrder={setOrderModalId} />
        </aside>
      </div>

      {returnLabelOpen && (
        <div className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={() => setReturnLabelOpen(false)}>
          <div className="w-full max-w-2xl bg-white dark:bg-gray-900 sm:rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-full sm:max-h-[90vh]" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-white/10 shrink-0">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white inline-flex items-center gap-2"><Package size={15} className="text-violet-600" /> Create Return Label</h2>
              <button type="button" onClick={() => setReturnLabelOpen(false)} className="h-11 w-11 sm:h-8 sm:w-8 inline-flex items-center justify-center text-gray-400 hover:text-gray-700" aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto">
              <ReturnLabelManager
                direction="return"
                initialOrderId={t.amazonOrderId ?? ''}
                autoLookupOnMount={!!t.amazonOrderId}
                onAttachLabel={attachLabelToDraft}
              />
            </div>
          </div>
        </div>
      )}

      {followUpOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={() => !followUpBusy && setFollowUpOpen(false)}>
          <div className="w-full max-w-lg bg-white dark:bg-gray-900 sm:rounded-xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-white/10">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Send a Message</h2>
              <button type="button" onClick={() => setFollowUpOpen(false)} disabled={followUpBusy} className="h-11 w-11 sm:h-8 sm:w-8 inline-flex items-center justify-center text-gray-400 hover:text-gray-700" aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-sm text-gray-600 dark:text-gray-300">Send another message to the buyer on this existing thread. Pending drafts stay as they are.</p>
              <textarea
                value={followUpBody}
                onChange={e => setFollowUpBody(e.target.value)}
                rows={6}
                placeholder="Write a follow-up to the buyer"
                className={FIELD}
                autoFocus
              />
              <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                <button type="button" onClick={() => followUpPhotoRef.current?.click()} disabled={followUpUploading || followUpBusy}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-md border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                  {followUpUploading ? <Loader2 size={14} className="animate-spin" /> : <ImageIcon size={14} />}
                  Add photos
                </button>
                <button type="button" onClick={() => followUpFileRef.current?.click()} disabled={followUpUploading || followUpBusy}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-md border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                  {followUpUploading ? <Loader2 size={14} className="animate-spin" /> : <Paperclip size={14} />}
                  Attach files
                </button>
              </div>
              <input ref={followUpPhotoRef} type="file" multiple accept={OUTBOUND_PHOTO_ACCEPT} className={FILE_INPUT_HIDDEN} onChange={e => onPickFollowUpFiles(e.target.files, 'photos')} />
              <input ref={followUpFileRef} type="file" multiple accept={OUTBOUND_ACCEPT} className={FILE_INPUT_HIDDEN} onChange={e => onPickFollowUpFiles(e.target.files, 'files')} />
              {followUpQueued.length > 0 && (
                <ul className="space-y-1">
                  {followUpQueued.map((a, i) => (
                    <li key={`${a.url ?? a.filename}-${i}`} className="flex items-center gap-2 text-xs text-gray-700 min-w-0">
                      <Paperclip size={12} className="text-gray-400 shrink-0" />
                      <span className="truncate min-w-0">{a.filename}</span>
                      <button type="button" onClick={() => setFollowUpQueued(q => q.filter((_, idx) => idx !== i))} className="ml-auto text-gray-400 hover:text-red-500" aria-label={`Remove ${a.filename}`}>
                        <X size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {followUpError && <p className="text-xs text-red-600 break-words">{followUpError}</p>}
              <button
                type="button"
                onClick={sendFollowUp}
                disabled={followUpBusy || followUpUploading}
                className="w-full min-h-[44px] px-3 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
              >
                {followUpBusy ? <Loader2 size={14} className="animate-spin inline" /> : 'Send message'}
              </button>
            </div>
          </div>
        </div>
      )}

      {escalateOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={() => !escalateBusy && setEscalateOpen(false)}>
          <div className="w-full max-w-lg bg-white dark:bg-gray-900 sm:rounded-xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-200 dark:border-white/10">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Escalate to Admin</h2>
              <button type="button" onClick={() => setEscalateOpen(false)} disabled={escalateBusy} className="h-11 w-11 sm:h-8 sm:w-8 inline-flex items-center justify-center text-gray-400 hover:text-gray-700" aria-label="Close">
                <X size={18} />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-sm text-gray-600 dark:text-gray-300">Explain why this thread needs admin attention. A note is required.</p>
              <textarea
                value={escalateNote}
                onChange={e => setEscalateNote(e.target.value)}
                rows={4}
                placeholder="Why is this being escalated?"
                className={FIELD}
                autoFocus
              />
              {escalateError && <p className="text-xs text-red-600 break-words">{escalateError}</p>}
              <button
                type="button"
                onClick={submitEscalation}
                disabled={escalateBusy}
                className="w-full min-h-[44px] lg:h-9 px-3 rounded-md bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-50"
              >
                {escalateBusy ? <Loader2 size={14} className="animate-spin inline" /> : 'Submit escalation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {orderModalId && (
        <div className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={() => setOrderModalId(null)}>
          <div className="w-full max-w-5xl h-[100dvh] sm:h-auto sm:max-h-[92vh] flex flex-col bg-gray-50 dark:bg-gray-900 sm:rounded-xl shadow-2xl overflow-hidden min-w-0" onClick={e => e.stopPropagation()}>
            <div className="shrink-0 flex items-center justify-between gap-2 px-3 sm:px-5 py-2 sm:py-3 border-b border-gray-200 dark:border-white/10 bg-white dark:bg-gray-900 min-w-0">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white font-mono break-all min-w-0">Order {o.order?.amazonOrderId}</h2>
              <button type="button" onClick={() => setOrderModalId(null)} className="h-11 w-11 sm:h-8 sm:w-8 shrink-0 inline-flex items-center justify-center text-gray-400 hover:text-gray-700 dark:hover:text-white" aria-label="Close"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain min-w-0">
              <OrderDetailView orderId={orderModalId} embedded onBack={() => setOrderModalId(null)} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function OrderContextBody({ o, onOpenOrder }: { o: OrderContext; onOpenOrder: (id: string) => void }) {
  return (
    <div className="text-xs space-y-2 min-w-0">
      <div className="hidden lg:flex items-center gap-1.5 font-semibold text-gray-700 dark:text-gray-300"><Package size={13} /> Order data</div>
      {!o.found ? (
        <div className="rounded-md bg-amber-50 text-amber-900 px-2 py-2 flex gap-1.5">
          <AlertCircle size={13} className="shrink-0 mt-0.5" />
          <span className="break-words min-w-0">{o.message}</span>
        </div>
      ) : o.order && (
        <>
          <button
            type="button"
            onClick={() => o.order && onOpenOrder(o.order.id)}
            title="Open the full order in a panel"
            className="font-mono text-amazon-blue hover:underline text-left break-all min-h-[44px] lg:min-h-0"
          >
            {o.order.amazonOrderId}{o.order.olmNumber != null ? ` · OLM-${o.order.olmNumber}` : ''}
          </button>
          <KV k="Order date" v={fmtD(o.order.purchaseDate)} />
          <KV k="Amazon status" v={o.order.orderStatus} />
          <KV k="Workflow" v={o.order.workflowStatus} />
          <KV k="Customer" v={o.order.shipToName ?? '—'} />
          <KV k="Ship to" v={[o.order.shipToCity, o.order.shipToState].filter(Boolean).join(', ') || '—'} />
          <KV k="Total" v={money(o.order.orderTotal, o.order.currency)} />
          {o.order.isBuyerRequestedCancel && <KV k="Cancel request" v={o.order.buyerCancelReason || 'Yes'} />}
          {o.order.replacedOrderId && <KV k="Replaces" v={o.order.replacedOrderId} />}
          {o.order.packages.map((p, i) => (
            <KV key={i} k={i === 0 ? 'Tracking' : `Package ${i + 1}`} v={`${p.carrier ?? '—'} ${p.trackingNumber ?? ''}`.trim()} />
          ))}
          {o.order.internalNotes && (
            <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
              <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Internal notes</div>
              <p className="text-gray-700 dark:text-gray-300 whitespace-pre-wrap break-words">{o.order.internalNotes}</p>
            </div>
          )}
          <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
            <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Items</div>
            {o.order.items.map((it, i) => (
              <div key={i} className="mb-1 min-w-0">
                <div className="text-gray-700 dark:text-gray-300 leading-tight break-words">{it.title ?? it.sku ?? '—'}</div>
                <div className="text-gray-400 break-all">{it.sku} · qty {it.quantity}{it.grade ? ` · ${it.grade}` : ''} · {money(it.itemPrice, o.order!.currency)}</div>
              </div>
            ))}
          </div>
        </>
      )}

      {(o.returns?.mfn.length || o.returns?.fba.length) ? (
        <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
          <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Returns</div>
          {o.returns?.mfn.map((r, i) => (
            <div key={`m${i}`} className="mb-1 text-gray-700 dark:text-gray-300 break-words">
              MFN {r.returnStatus ?? '—'} · {r.returnReason ?? '—'}{r.resolution ? ` · ${r.resolution}` : ''}
              {r.buyerComment && <div className="text-gray-500 break-words">{r.buyerComment}</div>}
              {r.trackingNumber && <div className="text-gray-500 break-all">{r.trackingNumber}</div>}
            </div>
          ))}
          {o.returns?.fba.map((r, i) => (
            <div key={`f${i}`} className="mb-1 text-gray-700 dark:text-gray-300 break-words">FBA {r.status ?? '—'} · {r.reason ?? r.sku}</div>
          ))}
        </div>
      ) : null}

      {(o.refunds && (o.refunds.finances.length + o.refunds.fba.length + o.refunds.issued.length) > 0) && (
        <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
          <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Refunds</div>
          {o.refunds.finances.map((r, i) => <div key={`rf${i}`} className="break-words">Finance {money(r.amount, 'USD')} · {fmtD(r.postedDate)}</div>)}
          {o.refunds.fba.map((r, i) => <div key={`rfa${i}`} className="break-words">FBA {money(r.refundAmount, 'USD')} · {fmtD(r.refundDate)}</div>)}
          {o.refunds.issued.map((r, i) => <div key={`ri${i}`} className="break-words">Issued {money(r.amount, 'USD')} · {r.reason}</div>)}
        </div>
      )}

      {o.replacements && o.replacements.length > 0 && (
        <div className="pt-1 border-t border-gray-200 dark:border-gray-700">
          <div className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Replacements</div>
          {o.replacements.map((r, i) => <div key={i} className="break-words">{r.replacementOrderId} · {r.title}</div>)}
        </div>
      )}
    </div>
  )
}

function Thumbs({ attachments }: { attachments: Attachment[] }) {
  if (!attachments.length) return null
  return (
    <div className="flex flex-wrap gap-2 mt-1.5">
      {attachments.map((a, i) => (
        a.url ? (
          <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" title={a.filename}
            className="block border border-gray-200 rounded-md overflow-hidden hover:border-indigo-400 max-w-full">
            {a.contentType.startsWith('image/')
              ? <img src={a.url} alt={a.filename} className="w-20 h-20 object-cover" />
              : <span className="flex items-center justify-center w-20 h-20 text-[10px] text-gray-500 px-1 text-center bg-gray-50 break-all">{a.filename}</span>}
          </a>
        ) : (
          <span key={i} className="inline-flex items-center gap-1 text-[10px] text-gray-500 border border-gray-200 rounded px-1.5 py-1 max-w-full break-all">
            <Paperclip size={10} className="shrink-0" /> {a.filename}
          </span>
        )
      ))}
    </div>
  )
}

function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-2 min-w-0">
      <span className="text-gray-500 shrink-0">{k}</span>
      <span className="text-gray-800 dark:text-gray-200 text-right break-all min-w-0">{v}</span>
    </div>
  )
}

function GuidelinesPanel({ guidelines, onChanged }: { guidelines: Guideline[]; onChanged: () => void }) {
  const [body, setBody] = useState('')
  async function add() {
    if (!body.trim()) return
    await fetch('/api/cs-beta/guidelines', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) })
    setBody(''); onChanged()
  }
  async function review(id: string, decision: 'APPROVED' | 'REJECTED') {
    await fetch(`/api/cs-beta/guidelines/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) })
    onChanged()
  }
  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-3 lg:p-4 space-y-3 min-w-0 overflow-x-hidden">
      <p className="text-sm text-gray-500 break-words">Approved guidelines are readable by Maximus. Proposed guidelines wait for an admin.</p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input value={body} onChange={e => setBody(e.target.value)} placeholder="Add an approved guideline"
          className={clsx(FIELD, 'flex-1 min-w-0')} />
        <button type="button" onClick={add} className="min-h-[44px] lg:h-8 lg:min-h-0 px-3 rounded-md bg-amazon-blue text-white text-sm lg:text-xs font-medium">Add</button>
      </div>
      <div className="space-y-2">
        {guidelines.map(g => (
          <div key={g.id} className="border border-gray-100 dark:border-gray-800 rounded-md p-2.5 lg:p-2 text-xs min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span className="font-semibold">{g.status}</span>
              <span className="text-gray-400 break-all min-w-0">{g.proposedBy}</span>
              {g.status === 'PROPOSED' && (
                <span className="ml-auto flex gap-2 w-full sm:w-auto">
                  <button type="button" onClick={() => review(g.id, 'APPROVED')} className="flex-1 sm:flex-none min-h-[44px] lg:min-h-0 px-3 lg:px-2 py-2 lg:py-0.5 rounded bg-green-600 text-white text-sm lg:text-xs">Approve</button>
                  <button type="button" onClick={() => review(g.id, 'REJECTED')} className="flex-1 sm:flex-none min-h-[44px] lg:min-h-0 px-3 lg:px-2 py-2 lg:py-0.5 rounded border border-gray-300 text-sm lg:text-xs">Reject</button>
                </span>
              )}
            </div>
            <p className="text-gray-700 dark:text-gray-300 whitespace-pre-wrap break-words">{g.body}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
