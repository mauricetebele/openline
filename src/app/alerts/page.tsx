'use client'

import { useState, useEffect, useCallback } from 'react'
import AppShell from '@/components/AppShell'
import { Bell, CheckCheck, AlertTriangle, Clock, ChevronLeft, ChevronRight, Copy, Check, Archive, ArchiveRestore, ExternalLink, DollarSign, Star } from 'lucide-react'
import { clsx } from 'clsx'

interface Alert {
  id: string
  type: string
  title: string
  message: string
  metadata: Record<string, unknown> | null
  readAt: string | null
  archivedAt: string | null
  createdAt: string
}

interface Pagination {
  page: number
  limit: number
  total: number
  totalPages: number
}

const TYPE_CONFIG: Record<string, { label: string; color: string; icon: typeof AlertTriangle }> = {
  RETURN_ICLOUD_ON: {
    label: 'iCloud ON',
    color: 'bg-red-500/10 text-red-400 border-red-500/20',
    icon: AlertTriangle,
  },
  CHARGEBACK_NEEDING_RESPONSE: {
    label: 'Chargeback Needing Response',
    color: 'bg-orange-500/10 text-orange-500 dark:text-orange-400 border-orange-500/20',
    icon: DollarSign,
  },
  CHARGEBACK_REFUND: {
    label: 'Chargeback Refund',
    color: 'bg-rose-500/10 text-rose-500 dark:text-rose-400 border-rose-500/20',
    icon: DollarSign,
  },
  NEGATIVE_FEEDBACK: {
    label: 'Negative Feedback',
    color: 'bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 border-yellow-500/20',
    icon: Star,
  },
}

/** "42" / "42.5" -> "$42.00" / "$42.50"; anything else is shown as-is. */
function formatChargebackAmount(amount: string): string {
  return /^\d+(\.\d+)?$/.test(amount) ? `$${Number(amount).toFixed(2)}` : amount
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return new Date(dateStr).toLocaleDateString()
}

function generateICloudLetter(firstName: string, productTitle: string): string {
  return `Dear ${firstName || 'Customer'},

Thank you for initiating your return request for ${productTitle || 'your item'}.

Our system has detected that the device associated with your order is still linked to an Apple ID (iCloud lock enabled).

For security and privacy reasons, we are unable to process a refund for any device that remains Apple ID locked.

To avoid delay in the processing of your return, please read the following:

Before returning your device, please ensure that "Find My iPhone" is turned off and the Apple ID is removed.

How to remove your Apple ID:

Option 1: Directly from the device
• Go to Settings
• Tap your name at the top
• Scroll down and tap Sign Out
• Enter your Apple ID password to confirm
• Then go to Settings > General > Transfer or Reset iPhone > Erase All Content and Settings

Option 2: From another iPhone or iPad
• Open Settings
• Tap your name
• Select the device from your list
• Tap Remove from Account

Option 3: From a computer (iCloud)
• Go to www.icloud.com
• Sign in with your Apple ID
• Click Find iPhone
• Select All Devices at the top
• Choose the device
• Click Remove from Account

If you have already shipped the device, you can still remove the Apple ID remotely using the iCloud steps above. This will allow us to proceed with your return once received.

If the device is returned while still Apple ID locked, we will be unable to complete a refund until the lock is removed.

If you need assistance, please reply to this message and our team will be happy to help.

Thank you for your cooperation.
Prime Mobility Returns`
}

type Tab = 'active' | 'archived'

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [pagination, setPagination] = useState<Pagination | null>(null)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('active')

  const fetchAlerts = useCallback(async (p: number, archived: boolean) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/alerts?page=${p}&limit=25&archived=${archived}`)
      if (!res.ok) return
      const data = await res.json()
      setAlerts(data.data)
      setPagination(data.pagination)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setPage(1)
  }, [tab])

  useEffect(() => {
    fetchAlerts(page, tab === 'archived')
  }, [page, tab, fetchAlerts])

  async function markAllRead() {
    await fetch('/api/alerts/mark-read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true }),
    })
    setAlerts(prev => prev.map(a => ({ ...a, readAt: a.readAt ?? new Date().toISOString() })))
  }

  async function markOneRead(id: string) {
    await fetch('/api/alerts/mark-read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id] }),
    })
    setAlerts(prev => prev.map(a => a.id === id ? { ...a, readAt: new Date().toISOString() } : a))
  }

  async function archiveOne(id: string) {
    await fetch('/api/alerts/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id] }),
    })
    setAlerts(prev => prev.filter(a => a.id !== id))
    if (pagination) setPagination(p => p ? { ...p, total: p.total - 1 } : p)
  }

  async function unarchiveOne(id: string) {
    await fetch('/api/alerts/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [id], unarchive: true }),
    })
    setAlerts(prev => prev.filter(a => a.id !== id))
    if (pagination) setPagination(p => p ? { ...p, total: p.total - 1 } : p)
  }

  async function archiveAllRead() {
    await fetch('/api/alerts/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true }),
    })
    // Remove all read alerts from the current view
    setAlerts(prev => prev.filter(a => !a.readAt))
    if (pagination) {
      const readCount = alerts.filter(a => a.readAt).length
      setPagination(p => p ? { ...p, total: p.total - readCount } : p)
    }
  }

  async function copyLetter(alertId: string, firstName: string, productTitle: string) {
    const letter = generateICloudLetter(firstName, productTitle)
    await navigator.clipboard.writeText(letter)
    setCopiedId(alertId)
    setTimeout(() => setCopiedId(null), 2000)
  }

  const unreadCount = alerts.filter(a => !a.readAt).length
  const readCount = alerts.filter(a => a.readAt).length

  return (
    <AppShell>
      <div className="max-w-4xl mx-auto px-4 py-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center">
              <Bell size={20} className="text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900 dark:text-white">Alerts</h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {pagination?.total ?? 0} {tab === 'archived' ? 'archived' : 'active'}
                {tab === 'active' && unreadCount > 0 && ` · ${unreadCount} unread`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {tab === 'active' && readCount > 0 && (
              <button
                onClick={archiveAllRead}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-white/10 rounded-lg transition-colors"
              >
                <Archive size={16} />
                Archive All Read
              </button>
            )}
            {tab === 'active' && unreadCount > 0 && (
              <button
                onClick={markAllRead}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 rounded-lg transition-colors"
              >
                <CheckCheck size={16} />
                Mark All Read
              </button>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 mb-4 bg-gray-100 dark:bg-white/5 rounded-lg p-1">
          <button
            onClick={() => setTab('active')}
            className={clsx(
              'flex-1 px-4 py-2 text-sm font-medium rounded-md transition-colors',
              tab === 'active'
                ? 'bg-white dark:bg-white/10 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300',
            )}
          >
            Active
          </button>
          <button
            onClick={() => setTab('archived')}
            className={clsx(
              'flex-1 px-4 py-2 text-sm font-medium rounded-md transition-colors',
              tab === 'archived'
                ? 'bg-white dark:bg-white/10 text-gray-900 dark:text-white shadow-sm'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300',
            )}
          >
            Archived
          </button>
        </div>

        {/* Alert list */}
        <div className="space-y-2">
          {loading && alerts.length === 0 ? (
            <div className="text-center py-12 text-gray-500 dark:text-gray-400">Loading...</div>
          ) : alerts.length === 0 ? (
            <div className="text-center py-12">
              <Bell size={40} className="mx-auto mb-3 text-gray-300 dark:text-gray-600" />
              <p className="text-gray-500 dark:text-gray-400 font-medium">
                {tab === 'archived' ? 'No archived alerts' : 'No alerts yet'}
              </p>
              <p className="text-sm text-gray-400 dark:text-gray-500 mt-1">
                {tab === 'archived'
                  ? 'Archived alerts will appear here'
                  : 'Alerts will appear here when notable events occur'}
              </p>
            </div>
          ) : (
            alerts.map(alert => {
              const cfg = TYPE_CONFIG[alert.type] ?? {
                label: alert.type,
                color: 'bg-gray-500/10 text-gray-400 border-gray-500/20',
                icon: Bell,
              }
              const Icon = cfg.icon
              const isUnread = !alert.readAt

              const orderId = alert.metadata?.orderId as string | undefined
              const serial = alert.metadata?.serial as string | undefined
              const buyerFirstName = alert.metadata?.buyerFirstName as string | undefined
              const productTitle = alert.metadata?.productTitle as string | undefined
              const isICloud = alert.type === 'RETURN_ICLOUD_ON'
              const isChargeback = alert.type === 'CHARGEBACK_NEEDING_RESPONSE'
              const isChargebackRefund = alert.type === 'CHARGEBACK_REFUND'
              const cbDetails: { label: string; value: string }[] = []
              if ((isChargeback || isChargebackRefund) && alert.metadata) {
                const m = alert.metadata
                if (m.amount) cbDetails.push({ label: 'Amount', value: formatChargebackAmount(String(m.amount)) })
                if (isChargebackRefund) {
                  if (m.postedDate) cbDetails.push({ label: 'Posted', value: new Date(String(m.postedDate)).toLocaleDateString() })
                  if (m.status) cbDetails.push({ label: 'Status', value: String(m.status) })
                } else {
                  if (m.dueDate) cbDetails.push({ label: 'Response due', value: String(m.dueDate) })
                  if (m.claimDate) cbDetails.push({ label: 'Claim date', value: String(m.claimDate) })
                  if (m.status) cbDetails.push({ label: 'Status', value: String(m.status) })
                }
              }
              const cbReason = isChargeback && alert.metadata?.reason ? String(alert.metadata.reason) : undefined
              const isFeedback = alert.type === 'NEGATIVE_FEEDBACK'
              const fbRating = isFeedback && alert.metadata?.rating != null ? Number(alert.metadata.rating) : undefined
              const fbDate = isFeedback && alert.metadata?.feedbackDate ? String(alert.metadata.feedbackDate) : undefined
              const fbComment = isFeedback && alert.metadata?.comment ? String(alert.metadata.comment) : undefined
              const fbAmazonNote = isFeedback && alert.metadata?.amazonNote ? String(alert.metadata.amazonNote) : undefined

              return (
                <div
                  key={alert.id}
                  className={clsx(
                    'w-full text-left flex items-start gap-3 p-4 rounded-xl border transition-all select-text',
                    isUnread
                      ? 'bg-white dark:bg-white/[0.04] border-gray-200 dark:border-white/10 shadow-sm'
                      : 'bg-gray-50 dark:bg-white/[0.02] border-gray-100 dark:border-white/5 opacity-70',
                  )}
                >
                  {/* Unread dot / mark-read button */}
                  <div className="pt-1.5 shrink-0">
                    {tab === 'active' && isUnread ? (
                      <button
                        onClick={() => markOneRead(alert.id)}
                        title="Mark as read"
                        className="w-2.5 h-2.5 rounded-full bg-blue-500 hover:bg-blue-400 transition-colors cursor-pointer"
                      />
                    ) : (
                      <div className="w-2.5 h-2.5 rounded-full bg-transparent" />
                    )}
                  </div>

                  {/* Icon */}
                  <div className={clsx('mt-0.5 p-2 rounded-lg border shrink-0', cfg.color)}>
                    <Icon size={16} />
                  </div>

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-0.5">
                      <span className={clsx(
                        'text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border',
                        cfg.color,
                      )}>
                        {cfg.label}
                      </span>
                      <span className="text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1">
                        <Clock size={11} />
                        {timeAgo(alert.createdAt)}
                      </span>
                    </div>
                    <p className={clsx(
                      'text-sm font-medium',
                      isUnread ? 'text-gray-900 dark:text-white' : 'text-gray-600 dark:text-gray-300',
                    )}>
                      {alert.title}
                    </p>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
                      {orderId ? (
                        <>
                          Order{' '}
                          <a
                            href={`https://sellercentral.amazon.com/orders-v3/order/${orderId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-600 dark:text-blue-400 hover:underline font-mono font-medium"
                          >
                            {orderId}
                          </a>
                          {isICloud && (
                          <a
                            href={`https://sellercentral.amazon.com/gp/returns/list/v2/ref=xx_myr_dnav_xx?searchBy=OrderId&searchString=${orderId}&marketplaceIds=A1AM78C64UM0Y8%2CA33AVAJ2PDY3EV%2CA39IBJ37TRP1C6%2CA2Q3Y263D00KWC%2CA17E79C6D8DWNP%2CA2EUQ1WTGCTBG2%2CA1PA6795UKMFR9%2CA1F83G8C2ARO7P%2CA19VAU5U5O7RUS%2CATVPDKIKX0DER%2CA2VIGQ35RCS4UG&tabId=viewAll&returnRequestState=viewAll&orderBy=CreatedDateDesc&selectedDateRange=30&pendingActionsFilterBy=null&isOnPendingActionsTab=false`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open this order's return in Amazon Seller Central"
                            className="ml-1.5 inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300 border border-amber-300 dark:border-amber-700/60 rounded px-1.5 py-0.5 hover:bg-amber-50 dark:hover:bg-amber-900/20 align-middle no-underline"
                          >
                            <ExternalLink size={10} /> Open Return
                          </a>
                          )}
                          {isFeedback && fbRating !== undefined && Number.isFinite(fbRating) && (
                            <span
                              title={`${fbRating} star rating`}
                              className="ml-1.5 inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded border align-middle bg-yellow-500/10 text-yellow-700 dark:text-yellow-400 border-yellow-500/30"
                            >
                              {fbRating}★
                            </span>
                          )}
                          {isICloud && serial && (
                            <> — iCloud Lock is ON for serial <span className="font-mono font-medium text-gray-700 dark:text-gray-300">{serial}</span></>
                          )}
                        </>
                      ) : (
                        alert.message
                      )}
                    </p>
                    {(isChargeback || isChargebackRefund) && (cbDetails.length > 0 || cbReason) && (
                      <div className="mt-1.5 text-xs text-gray-600 dark:text-gray-300 space-y-1">
                        {cbDetails.length > 0 && (
                          <div className="flex flex-wrap gap-x-4 gap-y-1">
                            {cbDetails.map(d => (
                              <span key={d.label} className="break-words">
                                <span className="text-gray-400 dark:text-gray-500">{d.label}:</span>{' '}
                                <span className="font-medium">{d.value}</span>
                              </span>
                            ))}
                          </div>
                        )}
                        {cbReason && (
                          <p className="break-words">
                            <span className="text-gray-400 dark:text-gray-500">Reason:</span> {cbReason}
                          </p>
                        )}
                      </div>
                    )}
                    {isFeedback && (fbDate || fbComment || fbAmazonNote) && (
                      <div className="mt-1.5 text-xs text-gray-600 dark:text-gray-300 space-y-1 min-w-0">
                        {fbDate && (
                          <p className="break-words">
                            <span className="text-gray-400 dark:text-gray-500">Feedback date:</span>{' '}
                            <span className="font-medium">{fbDate}</span>
                          </p>
                        )}
                        {fbComment && (
                          <p className="break-words whitespace-pre-wrap">
                            <span className="text-gray-400 dark:text-gray-500">Comment:</span> {fbComment}
                          </p>
                        )}
                        {fbAmazonNote && (
                          <p className="break-words">
                            <span className="inline-block mr-1.5 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/20">
                              Amazon note
                            </span>
                            {fbAmazonNote}
                          </p>
                        )}
                      </div>
                    )}
                    {alert.type === 'RETURN_ICLOUD_ON' && (
                      <button
                        onClick={() => copyLetter(alert.id, buyerFirstName ?? '', productTitle ?? '')}
                        className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20 hover:bg-amber-500/20"
                      >
                        {copiedId === alert.id ? (
                          <><Check size={13} /> Copied to Clipboard</>
                        ) : (
                          <><Copy size={13} /> Copy iCloud Letter</>
                        )}
                      </button>
                    )}
                  </div>

                  {/* Archive / Unarchive button */}
                  <div className="pt-1 shrink-0">
                    {tab === 'archived' ? (
                      <button
                        onClick={() => unarchiveOne(alert.id)}
                        title="Unarchive"
                        className="p-1.5 rounded-lg text-gray-400 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-500/10 transition-colors"
                      >
                        <ArchiveRestore size={16} />
                      </button>
                    ) : (
                      <button
                        onClick={() => archiveOne(alert.id)}
                        title="Archive"
                        className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors"
                      >
                        <Archive size={16} />
                      </button>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Pagination */}
        {pagination && pagination.totalPages > 1 && (
          <div className="flex items-center justify-center gap-2 mt-6">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
            >
              <ChevronLeft size={18} />
            </button>
            <span className="text-sm text-gray-500 dark:text-gray-400">
              Page {page} of {pagination.totalPages}
            </span>
            <button
              onClick={() => setPage(p => Math.min(pagination.totalPages, p + 1))}
              disabled={page >= pagination.totalPages}
              className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-white/10 disabled:opacity-30 transition-colors"
            >
              <ChevronRight size={18} />
            </button>
          </div>
        )}
      </div>
    </AppShell>
  )
}
