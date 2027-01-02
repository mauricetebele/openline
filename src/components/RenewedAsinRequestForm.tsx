'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Bot, ExternalLink, Loader2, Plus, RefreshCw, Send, Trash2 } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import {
  conversationEventBody,
  conversationEventTimestamp,
  conversationEvents,
  SELLER_REPLY_MAX_LENGTH,
  sentEventIds,
} from '@/lib/renewed-asin-requests/conversation'
import { fallbackNewTitle } from '@/lib/renewed-asin-requests/title'
import {
  buildRenewedAsinCaseMessage,
  CASE_MESSAGE_MAX_LENGTH,
  isCaseMessageLocked,
} from '@/lib/renewed-asin-requests/case-message'
import {
  amazonCaseUrl,
  amazonDpUrl,
  INTERNAL_SKU_MAX_LENGTH,
  parseAsin,
  parseInternalSku,
  RENEWED_ASIN_ATTRIBUTE_SUGGESTIONS,
  RENEWED_ASIN_REQUEST_STATUSES,
  type RenewedAsinDifference,
} from '@/lib/renewed-asin-requests/types'

const CARD = 'rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900'
const INPUT =
  'w-full h-9 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue/40'
const TEXTAREA =
  'w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue/40'
const BTN_PRIMARY =
  'inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50'
const BTN_SECONDARY =
  'inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50'

const STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  ready: 'Ready',
  sending_to_amazon: 'Sending to Amazon',
  submitted_to_amazon: 'Submitted to Amazon',
  awaiting_seller_reply: 'Awaiting Seller Reply',
  asin_created: 'ASIN created',
  rejected: 'Rejected',
}

const NORI_STYLES: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  done: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  error: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
}

interface EventRow {
  id: string
  actorType: string
  actorLabel: string
  action: string
  detail: string | null
  createdAt: string
}

interface RequestDetail {
  id: string
  status: string
  referenceAsin: string
  referenceTitle: string
  differences: RenewedAsinDifference[]
  notes: string | null
  newTitle: string | null
  proposedTitle: string | null
  assignedUpc: string | null
  newAsin: string | null
  amazonCaseId: string | null
  imagesFromAsin: string | null
  internalSku: string | null
  caseMessageDraft: string | null
  caseMessageApproved: string | null
  caseMessageApprovedAt: string | null
  caseMessageApprovedBy: string | null
  caseMessageTemplate?: string | null
  events: EventRow[]
}

interface NoriJob {
  id: string
  action: string
  status: string
  result: string | null
}

interface UpcOption {
  id: string
  upc: string
}

const EMPTY_DIFF: RenewedAsinDifference = { attribute: '', referenceValue: '', newValue: '' }

export default function RenewedAsinRequestForm({ requestId }: { requestId?: string }) {
  const router = useRouter()
  const isNew = !requestId
  const [loading, setLoading] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [lookingUp, setLookingUp] = useState(false)
  const [askingNori, setAskingNori] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [replying, setReplying] = useState(false)
  const [replyMessage, setReplyMessage] = useState('')
  const [internalSku, setInternalSku] = useState('')
  const [referenceAsin, setReferenceAsin] = useState('')
  const [referenceTitle, setReferenceTitle] = useState('')
  const [differences, setDifferences] = useState<RenewedAsinDifference[]>([{ ...EMPTY_DIFF }])
  const [notes, setNotes] = useState('')
  const [imagesFromAsin, setImagesFromAsin] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [status, setStatus] = useState('draft')
  const [assignedUpc, setAssignedUpc] = useState<string | null>(null)
  const [newAsin, setNewAsin] = useState('')
  const [amazonCaseId, setAmazonCaseId] = useState('')
  const [caseMessage, setCaseMessage] = useState('')
  const [caseMessageApproved, setCaseMessageApproved] = useState<string | null>(null)
  const [caseMessageApprovedAt, setCaseMessageApprovedAt] = useState<string | null>(null)
  const [caseMessageApprovedBy, setCaseMessageApprovedBy] = useState<string | null>(null)
  const [events, setEvents] = useState<EventRow[]>([])
  const [noriJob, setNoriJob] = useState<NoriJob | null>(null)
  const [availableUpcs, setAvailableUpcs] = useState<UpcOption[]>([])
  const [swapUpcId, setSwapUpcId] = useState('')
  const titleDirty = useRef(false)
  const caseMessageDirty = useRef(false)
  const pollRef = useRef<number | null>(null)

  const parsedAsin = parseAsin(referenceAsin)
  const fallbackTitle = useMemo(
    () => fallbackNewTitle(referenceTitle, differences),
    [referenceTitle, differences],
  )
  const liveTemplate = useMemo(
    () => buildRenewedAsinCaseMessage({
      referenceAsin: parsedAsin ?? referenceAsin,
      referenceTitle,
      differences,
      newTitle: newTitle.trim() || fallbackTitle,
      assignedUpc,
      imagesFromAsin: imagesFromAsin.trim() ? (parseAsin(imagesFromAsin) ?? imagesFromAsin) : null,
      notes,
    }),
    [assignedUpc, differences, fallbackTitle, imagesFromAsin, newTitle, notes, parsedAsin, referenceAsin, referenceTitle],
  )
  const caseMessageLocked = isCaseMessageLocked({
    caseMessageApproved,
    amazonCaseId,
    status,
  })
  const submitPending = noriJob?.action === 'renewed_asin_submit' && noriJob.status === 'pending'

  const applyRequest = useCallback((request: RequestDetail, job?: NoriJob | null) => {
    setInternalSku(request.internalSku ?? '')
    setReferenceAsin(request.referenceAsin)
    setReferenceTitle(request.referenceTitle)
    setDifferences(request.differences.length ? request.differences : [{ ...EMPTY_DIFF }])
    setNotes(request.notes ?? '')
    setImagesFromAsin(request.imagesFromAsin ?? '')
    setNewTitle(request.newTitle || request.proposedTitle || fallbackNewTitle(request.referenceTitle, request.differences))
    setStatus(request.status)
    setAssignedUpc(request.assignedUpc)
    setNewAsin(request.newAsin ?? '')
    setAmazonCaseId(request.amazonCaseId ?? '')
    setCaseMessageApproved(request.caseMessageApproved ?? null)
    setCaseMessageApprovedAt(request.caseMessageApprovedAt ?? null)
    setCaseMessageApprovedBy(request.caseMessageApprovedBy ?? null)
    const locked = isCaseMessageLocked(request)
    const nextMessage = locked
      ? (request.caseMessageApproved || request.caseMessageDraft || request.caseMessageTemplate || '')
      : (request.caseMessageDraft || request.caseMessageTemplate || buildRenewedAsinCaseMessage({
        referenceAsin: request.referenceAsin,
        referenceTitle: request.referenceTitle,
        differences: request.differences,
        newTitle: request.newTitle,
        assignedUpc: request.assignedUpc,
        imagesFromAsin: request.imagesFromAsin,
        notes: request.notes,
      }))
    setCaseMessage(nextMessage)
    setEvents(request.events ?? [])
    if (job !== undefined) setNoriJob(job)
    titleDirty.current = false
    caseMessageDirty.current = Boolean(request.caseMessageDraft)
  }, [])

  const loadAvailableUpcs = useCallback(async () => {
    const res = await fetch('/api/blank-upcs?status=available', { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (res.ok && Array.isArray(data.upcs)) {
      setAvailableUpcs(data.upcs.map((u: UpcOption) => ({ id: u.id, upc: u.upc })))
    }
  }, [])

  const load = useCallback(async () => {
    if (!requestId) return
    const res = await fetch(`/api/renewed-asin-requests/${requestId}`, { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'Could not load request')
    applyRequest(data.request, data.noriJob ?? null)
  }, [applyRequest, requestId])

  useEffect(() => {
    if (isNew) {
      void loadAvailableUpcs()
      return
    }
    setLoading(true)
    Promise.all([load(), loadAvailableUpcs()])
      .catch(err => toast.error(err instanceof Error ? err.message : 'Could not load request'))
      .finally(() => setLoading(false))
  }, [isNew, load, loadAvailableUpcs])

  useEffect(() => {
    if (isNew && !titleDirty.current && fallbackTitle) setNewTitle(fallbackTitle)
  }, [fallbackTitle, isNew])

  useEffect(() => {
    if (isNew || caseMessageLocked || caseMessageDirty.current) return
    setCaseMessage(liveTemplate)
  }, [caseMessageLocked, isNew, liveTemplate])

  useEffect(() => {
    if (!requestId || noriJob?.status !== 'pending') return
    const tick = async () => {
      try {
        const res = await fetch(`/api/renewed-asin-requests/${requestId}`, { cache: 'no-store' })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return
        setNoriJob(data.noriJob ?? null)
        setEvents(data.request?.events ?? [])
        if (data.request?.proposedTitle && !titleDirty.current) {
          setNewTitle(data.request.proposedTitle)
        } else if (data.request?.newTitle && !titleDirty.current) {
          setNewTitle(data.request.newTitle)
        }
        if (data.request?.status) setStatus(data.request.status)
        if (data.request?.newAsin) setNewAsin(data.request.newAsin)
        if (data.request?.amazonCaseId) setAmazonCaseId(data.request.amazonCaseId)
        if (data.request?.internalSku !== undefined) setInternalSku(data.request.internalSku ?? '')
        if (data.request?.notes !== undefined) setNotes(data.request.notes ?? '')
        if (data.request?.caseMessageApproved) {
          setCaseMessageApproved(data.request.caseMessageApproved)
          setCaseMessageApprovedAt(data.request.caseMessageApprovedAt ?? null)
          setCaseMessageApprovedBy(data.request.caseMessageApprovedBy ?? null)
          setCaseMessage(data.request.caseMessageApproved)
        }
        if (data.noriJob?.status === 'pending') {
          pollRef.current = window.setTimeout(() => { void tick() }, 4000)
        } else {
          setAskingNori(false)
          setSubmitting(false)
          setRefreshing(false)
          setReplying(false)
        }
      } catch { /* keep polling */ }
    }
    pollRef.current = window.setTimeout(() => { void tick() }, 4000)
    return () => { if (pollRef.current) window.clearTimeout(pollRef.current) }
  }, [noriJob?.status, requestId])

  async function lookupTitle() {
    if (!parsedAsin) {
      toast.error('Enter a 10-character Reference ASIN first')
      return
    }
    setLookingUp(true)
    try {
      const res = await fetch(`/api/renewed-asin-requests/lookup-title?asin=${encodeURIComponent(parsedAsin)}`)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Lookup failed')
      if (data.title) {
        setReferenceTitle(data.title)
        toast.success(data.source === 'catalog' ? 'Title filled from Amazon catalog' : 'Title filled from stored listing')
      } else {
        toast.message('No catalog title found — paste the Reference ASIN title')
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lookup failed')
    } finally {
      setLookingUp(false)
    }
  }

  function payload() {
    const imagesAsin = imagesFromAsin.trim() ? parseAsin(imagesFromAsin) : null
    return {
      referenceAsin: parsedAsin ?? referenceAsin,
      referenceTitle,
      differences: differences.filter(d => d.attribute || d.referenceValue || d.newValue),
      notes,
      newTitle: newTitle.trim() || fallbackTitle,
      imagesFromAsin: imagesAsin,
      internalSku: parseInternalSku(internalSku),
      ...(!isNew && !caseMessageLocked ? { caseMessageDraft: caseMessage.trim() || null } : {}),
    }
  }

  async function save(nextStatus?: string) {
    if (!parsedAsin) {
      toast.error('Reference ASIN must be 10 characters')
      return null
    }
    if (imagesFromAsin.trim() && !parseAsin(imagesFromAsin)) {
      toast.error('Use Images From ASIN must be 10 characters')
      return null
    }
    const sku = parseInternalSku(internalSku)
    if (sku && sku.length > INTERNAL_SKU_MAX_LENGTH) {
      toast.error(`Internal SKU must be ${INTERNAL_SKU_MAX_LENGTH} characters or fewer`)
      return null
    }
    setSaving(true)
    try {
      if (isNew) {
        const res = await fetch('/api/renewed-asin-requests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload()),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Could not create request')
        toast.success(data.request?.assignedUpc ? `Saved and assigned UPC ${data.request.assignedUpc}` : 'Saved. No UPC was available to assign.')
        router.replace(`/renewed-asin-requests/${data.request.id}`)
        return data.request as RequestDetail
      }
      const res = await fetch(`/api/renewed-asin-requests/${requestId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload(),
          status: nextStatus ?? status,
          newAsin: newAsin || null,
          amazonCaseId: amazonCaseId || null,
          imagesFromAsin: imagesFromAsin.trim() ? parseAsin(imagesFromAsin) : null,
          internalSku: parseInternalSku(internalSku),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save request')
      applyRequest(data.request, data.noriJob ?? noriJob)
      toast.success('Saved')
      return data.request as RequestDetail
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed')
      return null
    } finally {
      setSaving(false)
    }
  }

  async function askNori() {
    const saved = isNew ? await save() : await save()
    const id = saved?.id ?? requestId
    if (!id) return
    setAskingNori(true)
    try {
      const res = await fetch(`/api/renewed-asin-requests/${id}/ask-nori`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (data.request) applyRequest(data.request, data.noriJob ?? null)
      if (!res.ok) throw new Error(data.error || 'Could not reach Nori')
      toast.success(data.message || 'Request sent to Nori')
      if (isNew) router.replace(`/renewed-asin-requests/${id}`)
    } catch (err) {
      setAskingNori(false)
      toast.error(err instanceof Error ? err.message : 'Could not reach Nori')
    }
  }

  async function saveCaseMessageDraft() {
    if (!requestId) {
      toast.error('Save the request first')
      return
    }
    if (caseMessageLocked) {
      toast.error('The case message is locked after approval')
      return
    }
    const draft = caseMessage.trim()
    if (draft.length > CASE_MESSAGE_MAX_LENGTH) {
      toast.error(`Case message must be ${CASE_MESSAGE_MAX_LENGTH} characters or fewer`)
      return
    }
    setSavingDraft(true)
    try {
      const res = await fetch(`/api/renewed-asin-requests/${requestId}/case-message`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseMessageDraft: draft || null }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not save draft')
      applyRequest(data.request, data.noriJob ?? noriJob)
      toast.success('Draft saved')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save draft')
    } finally {
      setSavingDraft(false)
    }
  }

  function resetCaseMessageToTemplate() {
    if (caseMessageLocked) return
    caseMessageDirty.current = false
    setCaseMessage(liveTemplate)
  }

  async function approveAndSendToAmazon() {
    if (!requestId) {
      toast.error('Save the request first')
      return
    }
    if (amazonCaseId.trim()) {
      toast.error('This request already has an Amazon case ID')
      return
    }
    const approvedMessage = caseMessage.trim()
    if (!approvedMessage) {
      toast.error('Enter the case message to Amazon')
      return
    }
    if (approvedMessage.length > CASE_MESSAGE_MAX_LENGTH) {
      toast.error(`Case message must be ${CASE_MESSAGE_MAX_LENGTH} characters or fewer`)
      return
    }
    if (!window.confirm('Approve this message and send it to Amazon? Nori will create the case and send this exact text.')) return
    const saved = await save('ready')
    if (!saved) return
    setSubmitting(true)
    try {
      const res = await fetch(`/api/renewed-asin-requests/${requestId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvedMessage }),
      })
      const data = await res.json().catch(() => ({}))
      if (data.request) applyRequest(data.request, data.noriJob ?? null)
      if (!res.ok) throw new Error(data.error || 'Submit failed')
      toast.success(data.message || 'Approved message sent to Nori')
      if (data.noriJob?.status !== 'pending') setSubmitting(false)
    } catch (err) {
      setSubmitting(false)
      toast.error(err instanceof Error ? err.message : 'Submit failed')
    }
  }

  async function refreshCaseStatus() {
    if (!requestId) {
      toast.error('Save the request first')
      return
    }
    const caseId = amazonCaseId.trim()
    if (!caseId) {
      toast.error('Amazon case ID is required to refresh status')
      return
    }
    const saved = await save()
    if (!saved) return
    const savedCaseId = saved.amazonCaseId?.trim() || caseId
    setRefreshing(true)
    try {
      const res = await fetch(`/api/renewed-asin-requests/${requestId}/refresh`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (data.request) applyRequest(data.request, data.noriJob ?? null)
      if (!res.ok) throw new Error(data.error || 'Could not refresh case status')
      toast.success(`Nori is checking case ${savedCaseId}…`)
      if (data.noriJob?.status !== 'pending') setRefreshing(false)
    } catch (err) {
      setRefreshing(false)
      toast.error(err instanceof Error ? err.message : 'Could not refresh case status')
    }
  }

  async function sendReplyToAmazon() {
    if (!requestId) {
      toast.error('Save the request first')
      return
    }
    const caseId = amazonCaseId.trim()
    if (!caseId) {
      toast.error('Amazon case ID is required to reply')
      return
    }
    const message = replyMessage.trim()
    if (!message) {
      toast.error('Enter a reply to Amazon')
      return
    }
    if (message.length > SELLER_REPLY_MAX_LENGTH) {
      toast.error(`Reply must be ${SELLER_REPLY_MAX_LENGTH} characters or fewer`)
      return
    }
    if (!window.confirm(`Nori will post this to Amazon case ${caseId} exactly as written`)) return
    const saved = await save()
    if (!saved) return
    const savedCaseId = saved.amazonCaseId?.trim() || caseId
    if (!savedCaseId) {
      toast.error('Amazon case ID is required to reply')
      return
    }
    setReplying(true)
    try {
      const res = await fetch(`/api/renewed-asin-requests/${requestId}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      })
      const data = await res.json().catch(() => ({}))
      if (data.request) applyRequest(data.request, data.noriJob ?? null)
      if (!res.ok) throw new Error(data.error || 'Could not send reply')
      setReplyMessage('')
      toast.success(data.message || `Nori will post this to Amazon case ${savedCaseId}`)
      if (data.noriJob?.status !== 'pending') setReplying(false)
    } catch (err) {
      setReplying(false)
      toast.error(err instanceof Error ? err.message : 'Could not send reply')
    }
  }

  async function swapUpc() {
    if (!requestId) return
    const res = await fetch(`/api/renewed-asin-requests/${requestId}/swap-upc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(swapUpcId ? { upcId: swapUpcId } : {}),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not swap UPC')
      return
    }
    applyRequest(data.request, data.noriJob ?? noriJob)
    setSwapUpcId('')
    await loadAvailableUpcs()
    toast.success(`Assigned UPC ${data.request.assignedUpc}`)
  }

  async function addNote() {
    if (!requestId) return
    const note = window.prompt('Add a history note')
    if (!note?.trim()) return
    const res = await fetch(`/api/renewed-asin-requests/${requestId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      toast.error(data.error || 'Could not add note')
      return
    }
    applyRequest(data.request, data.noriJob ?? noriJob)
  }

  if (loading) {
    return <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={14} className="animate-spin" /> Loading…</div>
  }

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/renewed-asin-requests" className={BTN_SECONDARY}>All requests</Link>
        <Link href="/renewed-asin-requests/upcs" className={BTN_SECONDARY}>UPC bank</Link>
        {noriJob && (
          <span className={clsx('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', NORI_STYLES[noriJob.status] ?? NORI_STYLES.pending)}>
            Nori {noriJob.action.replace('renewed_asin_', '')}: {noriJob.status}
          </span>
        )}
      </div>

      <section className={clsx(CARD, 'p-4 space-y-3')}>
        <h2 className="text-sm font-semibold">1. Reference ASIN</h2>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Internal SKU</label>
          <input
            value={internalSku}
            onChange={e => setInternalSku(e.target.value)}
            onBlur={() => setInternalSku(parseInternalSku(internalSku) ?? '')}
            placeholder="Optional internal SKU"
            maxLength={INTERNAL_SKU_MAX_LENGTH}
            className={clsx(INPUT, 'font-mono')}
          />
        </div>
        <div className="grid gap-3 md:grid-cols-[1fr_auto]">
          <div>
            <label className="block text-xs text-gray-500 mb-1">Reference ASIN</label>
            <input
              value={referenceAsin}
              onChange={e => setReferenceAsin(e.target.value)}
              onBlur={() => { if (parsedAsin && !referenceTitle) void lookupTitle() }}
              placeholder="B0XXXXXXXX or amazon.com/dp/…"
              className={clsx(INPUT, 'font-mono')}
            />
          </div>
          <div className="flex items-end gap-2">
            {parsedAsin && (
              <a href={amazonDpUrl(parsedAsin)} target="_blank" rel="noreferrer" className={BTN_SECONDARY}>
                <ExternalLink size={14} /> amazon.com/dp/{parsedAsin}
              </a>
            )}
            <button type="button" className={BTN_SECONDARY} onClick={() => void lookupTitle()} disabled={lookingUp}>
              {lookingUp ? <Loader2 size={14} className="animate-spin" /> : null}
              Look up title
            </button>
          </div>
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Reference title</label>
          <textarea
            value={referenceTitle}
            onChange={e => setReferenceTitle(e.target.value)}
            placeholder="Paste the Reference ASIN title if lookup is unavailable"
            rows={3}
            className={clsx(TEXTAREA, 'whitespace-pre-wrap break-words')}
          />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Use Images From ASIN</label>
          <input
            value={imagesFromAsin}
            onChange={e => setImagesFromAsin(e.target.value)}
            onBlur={() => {
              const parsed = parseAsin(imagesFromAsin)
              if (parsed) setImagesFromAsin(parsed)
            }}
            placeholder="Optional 10-character ASIN"
            className={clsx(INPUT, 'font-mono')}
          />
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Leave blank to use the reference ASIN&apos;s images</p>
        </div>
      </section>

      <section className={clsx(CARD, 'p-4 space-y-3')}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">2. Differences from the Reference ASIN</h2>
          <button
            type="button"
            className={BTN_SECONDARY}
            onClick={() => setDifferences(prev => [...prev, { ...EMPTY_DIFF }])}
          >
            <Plus size={14} /> Add row
          </button>
        </div>
        <div className="space-y-2">
          {differences.map((row, idx) => (
            <div key={idx} className="grid gap-2 md:grid-cols-[1fr_1fr_1fr_auto]">
              <input
                list="renewed-asin-attrs"
                value={row.attribute}
                onChange={e => setDifferences(prev => prev.map((r, i) => i === idx ? { ...r, attribute: e.target.value } : r))}
                placeholder="Attribute"
                className={INPUT}
              />
              <input
                value={row.referenceValue}
                onChange={e => setDifferences(prev => prev.map((r, i) => i === idx ? { ...r, referenceValue: e.target.value } : r))}
                placeholder="Reference value"
                className={INPUT}
              />
              <input
                value={row.newValue}
                onChange={e => setDifferences(prev => prev.map((r, i) => i === idx ? { ...r, newValue: e.target.value } : r))}
                placeholder="New value"
                className={INPUT}
              />
              <button
                type="button"
                className={BTN_SECONDARY}
                onClick={() => setDifferences(prev => prev.length === 1 ? [{ ...EMPTY_DIFF }] : prev.filter((_, i) => i !== idx))}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
        <datalist id="renewed-asin-attrs">
          {RENEWED_ASIN_ATTRIBUTE_SUGGESTIONS.map(a => <option key={a} value={a} />)}
        </datalist>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Notes</label>
          <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} className={TEXTAREA} placeholder="Anything else Amazon should know" />
        </div>
      </section>

      <section className={clsx(CARD, 'p-4 space-y-3')}>
        <h2 className="text-sm font-semibold">3. Title for the Newly Created ASIN</h2>
        <textarea
          value={newTitle}
          onChange={e => { titleDirty.current = true; setNewTitle(e.target.value) }}
          placeholder={fallbackTitle || 'Title for the Newly Created ASIN'}
          rows={3}
          className={clsx(TEXTAREA, 'whitespace-pre-wrap break-words')}
        />
        <p className="whitespace-normal break-words text-xs text-gray-500">
          Fallback swap: {fallbackTitle || 'enter a reference title and differences to generate one'}.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BTN_PRIMARY} onClick={() => void askNori()} disabled={askingNori || saving}>
            {askingNori || noriJob?.status === 'pending' ? <Loader2 size={14} className="animate-spin" /> : <Bot size={14} />}
            Ask Nori
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            onClick={() => { titleDirty.current = false; setNewTitle(fallbackTitle) }}
            disabled={!fallbackTitle}
          >
            Use fallback title
          </button>
        </div>
        {noriJob?.result && (
          <p className="whitespace-pre-wrap break-words text-xs text-gray-600 dark:text-gray-300">{noriJob.result}</p>
        )}
      </section>

      <section className={clsx(CARD, 'p-4 space-y-3')}>
        <h2 className="text-sm font-semibold">4. Assigned UPC</h2>
        {isNew ? (
          <p className="text-sm text-gray-600 dark:text-gray-300">A blank UPC is assigned automatically when you save this request.</p>
        ) : (
          <>
            <p className="font-mono text-sm">{assignedUpc || 'No UPC assigned'}</p>
            <div className="flex flex-wrap gap-2">
              <select value={swapUpcId} onChange={e => setSwapUpcId(e.target.value)} className={clsx(INPUT, 'md:w-64')}>
                <option value="">Next available UPC</option>
                {availableUpcs.map(u => <option key={u.id} value={u.id}>{u.upc}</option>)}
              </select>
              <button type="button" className={BTN_SECONDARY} onClick={() => void swapUpc()} disabled={status === 'asin_created'}>
                Swap UPC
              </button>
            </div>
          </>
        )}
      </section>

      {!isNew && (
        <section className={clsx(CARD, 'p-4 space-y-3')}>
          <h2 className="text-sm font-semibold">Status</h2>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="block text-xs text-gray-500 mb-1">Workflow</label>
              <select value={status} onChange={e => setStatus(e.target.value)} className={INPUT}>
                {RENEWED_ASIN_REQUEST_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">New ASIN</label>
              <input value={newAsin} onChange={e => setNewAsin(e.target.value)} className={clsx(INPUT, 'font-mono')} placeholder="When Amazon creates it" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Amazon case ID</label>
              <div className="flex flex-wrap items-center gap-2">
                <input value={amazonCaseId} onChange={e => setAmazonCaseId(e.target.value)} className={clsx(INPUT, 'font-mono min-w-0 flex-1')} />
                {amazonCaseId.trim() ? (
                  <>
                    <a
                      href={amazonCaseUrl(amazonCaseId.trim())}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 text-xs font-mono text-amazon-blue hover:underline"
                    >
                      <ExternalLink size={12} />
                      {amazonCaseId.trim()}
                    </a>
                    <button
                      type="button"
                      title="Refresh status"
                      aria-label={`Refresh status for case ${amazonCaseId.trim()}`}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
                      disabled={refreshing || noriJob?.status === 'pending'}
                      onClick={() => void refreshCaseStatus()}
                    >
                      {refreshing || (noriJob?.action === 'renewed_asin_refresh' && noriJob.status === 'pending')
                        ? <Loader2 size={14} className="animate-spin" />
                        : <RefreshCw size={14} />}
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          </div>
          <div className="space-y-2">
            <label className="block text-xs text-gray-500 mb-1">Case message to Amazon</label>
            <textarea
              value={caseMessage}
              onChange={e => {
                caseMessageDirty.current = true
                setCaseMessage(e.target.value)
              }}
              readOnly={caseMessageLocked}
              rows={16}
              maxLength={CASE_MESSAGE_MAX_LENGTH}
              placeholder="Review and edit the Amazon Renewed case message"
              className={clsx(TEXTAREA, 'whitespace-pre-wrap break-words font-mono text-xs', caseMessageLocked && 'bg-gray-50 dark:bg-gray-800/80')}
            />
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {caseMessageLocked
                ? (caseMessageApprovedBy
                  ? `Approved by ${caseMessageApprovedBy}${caseMessageApprovedAt ? ` · ${new Date(caseMessageApprovedAt).toLocaleString()}` : ''}`
                  : 'This message is locked after submission.')
                : 'Edit the suggested message, save a draft, or reset it to the template. Approve to create the Amazon case and send this exact text.'}
            </p>
            {!caseMessageLocked ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={BTN_SECONDARY} onClick={() => void saveCaseMessageDraft()} disabled={savingDraft || saving || submitting}>
                  {savingDraft ? <Loader2 size={14} className="animate-spin" /> : null}
                  Save draft
                </button>
                <button type="button" className={BTN_SECONDARY} onClick={resetCaseMessageToTemplate} disabled={savingDraft || saving || submitting}>
                  Reset to template
                </button>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className={BTN_PRIMARY}
            onClick={() => void approveAndSendToAmazon()}
            disabled={
              submitting
              || saving
              || submitPending
              || Boolean(amazonCaseId.trim())
              || status === 'sending_to_amazon'
              || status === 'asin_created'
              || Boolean(caseMessageApproved)
              || !caseMessage.trim()
            }
          >
            {submitting || submitPending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            Approve & send to Amazon
          </button>
          {(() => {
            const latest = [...events].reverse().find(ev => ev.detail)
            if (!latest) return null
            return (
              <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 px-3 py-2">
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Latest update · {latest.actorLabel} · {new Date(latest.createdAt).toLocaleString()}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-gray-800 dark:text-gray-200">
                  {latest.action === 'amazon_message' || latest.action === 'seller_reply_requested' || latest.action === 'seller_reply_sent'
                    ? conversationEventBody(latest)
                    : latest.detail}
                </p>
              </div>
            )
          })()}
        </section>
      )}

      {!isNew && amazonCaseId.trim() ? (
        <section className={clsx(CARD, 'p-4 space-y-3')}>
          <h2 className="text-sm font-semibold">Case conversation</h2>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Amazon case <span className="font-mono">{amazonCaseId.trim()}</span>
          </p>
          {(() => {
            const thread = conversationEvents(events)
            const sentIds = sentEventIds(events)
            if (thread.length === 0) {
              return <p className="text-sm text-gray-500 dark:text-gray-400">No case messages yet.</p>
            }
            return (
              <ol className="space-y-3">
                {thread.map(ev => {
                  const fromAmazon = ev.action === 'amazon_message'
                  const pendingSend = ev.action === 'seller_reply_requested' && ev.id && !sentIds.has(ev.id)
                  const sentOnly = ev.action === 'seller_reply_sent'
                  const stamp = conversationEventTimestamp(ev)
                  return (
                    <li
                      key={ev.id}
                      className={clsx('flex', fromAmazon ? 'justify-start' : 'justify-end')}
                    >
                      <div
                        className={clsx(
                          'max-w-[85%] rounded-lg px-3 py-2 text-sm',
                          fromAmazon
                            ? 'bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100'
                            : sentOnly
                              ? 'bg-green-50 text-green-800 dark:bg-green-900/30 dark:text-green-300'
                              : 'bg-amazon-blue text-white',
                        )}
                      >
                        <div className={clsx(
                          'mb-1 flex flex-wrap gap-x-2 text-xs',
                          fromAmazon || sentOnly ? 'text-gray-500 dark:text-gray-400' : 'text-blue-100',
                        )}>
                          <span>{fromAmazon ? 'Amazon' : (ev.actorLabel || 'You')}</span>
                          <span>{new Date(stamp).toLocaleString()}</span>
                          {pendingSend ? <span>Sending via Nori…</span> : null}
                        </div>
                        <p className="whitespace-pre-wrap break-words">{conversationEventBody(ev)}</p>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )
          })()}
          <div>
            <label className="block text-xs text-gray-500 mb-1">Reply to Amazon</label>
            <textarea
              value={replyMessage}
              onChange={e => setReplyMessage(e.target.value)}
              rows={4}
              maxLength={SELLER_REPLY_MAX_LENGTH}
              placeholder="Write the reply Nori should post to the Amazon case"
              className={clsx(TEXTAREA, 'whitespace-pre-wrap break-words')}
            />
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {replyMessage.trim().length}/{SELLER_REPLY_MAX_LENGTH}
            </p>
          </div>
          <button
            type="button"
            className={BTN_PRIMARY}
            onClick={() => void sendReplyToAmazon()}
            disabled={replying || saving || noriJob?.status === 'pending' || !replyMessage.trim()}
          >
            {replying || (noriJob?.action === 'renewed_asin_reply' && noriJob.status === 'pending')
              ? <Loader2 size={14} className="animate-spin" />
              : <Send size={14} />}
            Send via Nori
          </button>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="button" className={BTN_PRIMARY} onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : null}
          {isNew ? 'Create request' : 'Save'}
        </button>
        {!isNew && status === 'draft' && (
          <button type="button" className={BTN_SECONDARY} onClick={() => void save('ready')} disabled={saving}>
            Mark ready
          </button>
        )}
      </div>

      {!isNew && (
        <section className={clsx(CARD, 'p-4 space-y-3')}>
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">History</h2>
            <button type="button" className={BTN_SECONDARY} onClick={() => void addNote()}>Add note</button>
          </div>
          {events.length === 0 ? (
            <p className="text-sm text-gray-500">No history yet.</p>
          ) : (
            <ul className="space-y-2">
              {events.map(ev => (
                <li key={ev.id} className="text-sm">
                  <div className="flex flex-wrap gap-x-2 text-xs text-gray-500">
                    <span>{new Date(ev.createdAt).toLocaleString()}</span>
                    <span>{ev.actorLabel}</span>
                    <span>{ev.action}</span>
                  </div>
                  {(() => {
                    const text = ev.action === 'amazon_message' || ev.action === 'seller_reply_requested' || ev.action === 'seller_reply_sent'
                      ? conversationEventBody(ev)
                      : ev.detail
                    return text ? <p className="text-gray-800 dark:text-gray-200 whitespace-pre-wrap">{text}</p> : null
                  })()}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
