'use client'
import { useEffect, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { toast } from 'sonner'
import { ClipboardCheck, MapPin, RefreshCcw, AlertCircle, X, Truck, Plus, Trash2, ExternalLink, Mail, Pencil, Check } from 'lucide-react'
import { generateInvoicePDF } from '@/lib/generate-wholesale-invoice'
import EmailDocumentModal from '@/components/EmailDocumentModal'

const SO_STATUS_COLOR: Record<string, string> = {
  PENDING_APPROVAL: 'bg-amber-100 text-amber-700',
  DRAFT: 'bg-gray-100 text-gray-600',
  CONFIRMED: 'bg-blue-100 text-blue-700',
  INVOICED: 'bg-yellow-100 text-yellow-700',
  PARTIALLY_PAID: 'bg-orange-100 text-orange-700',
  PAID: 'bg-green-100 text-green-700',
}


interface OrderItem {
  id: string; productId?: string; sku?: string; title: string; description?: string
  quantity: number; unitPrice: number; discount: number; total: number; taxable: boolean
  isInvoiceAddon?: boolean
  product?: { id: string; sku: string } | null
  grade?: { grade: string } | null
}

interface SerialAssignment {
  id: string
  inventorySerial: { id: string; serialNumber: string; productId: string }
}

interface Allocation {
  id: string; amount: number
  payment: { id: string; paymentNumber?: string; paymentDate: string; method: string; reference?: string }
}

interface CreditMemoAllocation {
  id: string; amount: number; createdAt: string
  creditMemo: { id: string; memoNumber: string }
}

interface Address { addressLine1: string; addressLine2?: string; city: string; state: string; postalCode: string }

interface Order {
  id: string; orderNumber: string; status: string; fulfillmentStatus: string; orderDate: string; dueDate?: string
  customerPoNumber?: string
  customer: { id: string; companyName: string; paymentTerms: string; email?: string }
  items: OrderItem[]
  allocations: Allocation[]
  creditMemoAllocations: CreditMemoAllocation[]
  serialAssignments?: SerialAssignment[]
  shippingAddress: Address | null
  billingAddress:  Address | null
  subtotal: number; discountPct: number; discountAmt: number
  taxRate: number; taxAmt: number; shippingCost: number
  total: number; paidAmount: number; balance: number
  notes?: string; internalNotes?: string
  invoiceNumber?: string; invoicedAt?: string
  shipCarrier?: string; shipTracking?: string; shippedAt?: string
  actualShippingCost?: number
  wholesaleLabels?: { id: string; trackingNumber: string; shipmentId: string; serviceLabel?: string; createdAt: string }[]
}

export default function WholesaleOrderDetailManager({ id }: { id: string }) {
  const router = useRouter()
  const [order, setOrder] = useState<Order | null>(null)
  const [loading, setLoading] = useState(true)
  const [transitioning, setTransitioning] = useState(false)
  const [showProcessModal, setShowProcessModal] = useState(false)
  const [showInvoiceModal, setShowInvoiceModal] = useState(false)
  const [trackingStatus, setTrackingStatus] = useState<Record<string, {
    status: string | null; carrier: string; trackingNumber: string; trackingUrl: string
    deliveredAt: string | null; estimatedDelivery: string | null; error?: string
  }>>({})
  const [trackingLoading, setTrackingLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [emailModal, setEmailModal] = useState(false)
  const [editingPo, setEditingPo] = useState(false)
  const [poInput, setPoInput] = useState('')
  const [savingPo, setSavingPo] = useState(false)
  const [editingShipCost, setEditingShipCost] = useState(false)
  const [shipCostInput, setShipCostInput] = useState('')
  const [savingShipCost, setSavingShipCost] = useState(false)
  // Inline edit for tracking # / carrier on a shipped order.
  const [editingTracking, setEditingTracking] = useState(false)
  const [trackingInput, setTrackingInput] = useState('')
  const [carrierInput, setCarrierInput] = useState('')
  const [savingTracking, setSavingTracking] = useState(false)
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null)
  const [priceInput, setPriceInput] = useState('')
  const [savingPrice, setSavingPrice] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/wholesale/orders/${id}`)
      if (res.ok) setOrder(await res.json())
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => { load() }, [load])

  // Track ALL pieces: one lookup per tracking number (every box of a multi-piece
  // shipment), falling back to the master tracking for single-piece orders.
  const fetchTracking = useCallback(async () => {
    if (!order) return
    const list = order.wholesaleLabels && order.wholesaleLabels.length
      ? order.wholesaleLabels.map(l => l.trackingNumber)
      : (order.shipTracking ? [order.shipTracking] : [])
    if (!list.length) return
    setTrackingLoading(true)
    try {
      const entries = await Promise.all(list.map(async (tn) => {
        try {
          const res = await fetch(`/api/wholesale/orders/${id}/tracking?tracking=${encodeURIComponent(tn)}`)
          const data = await res.json()
          return [tn, data] as const
        } catch {
          return [tn, { trackingNumber: tn, status: null, carrier: '', trackingUrl: '', deliveredAt: null, estimatedDelivery: null, error: 'Failed to fetch' }] as const
        }
      }))
      setTrackingStatus(Object.fromEntries(entries))
    } finally {
      setTrackingLoading(false)
    }
  }, [id, order])

  async function transition(newStatus: string) {
    setTransitioning(true)
    try {
      const res = await fetch(`/api/wholesale/orders/${id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newStatus }),
      })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error ?? 'Failed'); return }
      if (data.warning) toast.warning(data.warning)
      if (data.alerts?.length) data.alerts.forEach((a: string) => toast.warning(a))
      if (data.autoProcessed) {
        toast.success('Order approved & auto-processed to fulfillment')
      } else {
        toast.success(`Status updated to ${newStatus}`)
      }
      load()
    } finally {
      setTransitioning(false)
    }
  }

  async function deleteOrder() {
    if (!confirm('Are you sure you want to delete this order? This cannot be undone.')) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/wholesale/orders/${id}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) { toast.error(data.error ?? 'Failed to delete'); return }
      toast.success('Order deleted')
      router.push('/wholesale/orders')
    } finally {
      setDeleting(false)
    }
  }

  const fmt = (n: number) => Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

  if (loading) return <div className="p-8 text-center text-gray-400 text-sm">Loading…</div>
  if (!order)  return <div className="p-8 text-center text-gray-400 text-sm">Order not found</div>

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-4">
        <button onClick={() => router.back()} className="text-sm text-gray-500 hover:text-gray-700">←</button>
        <h1 className="font-mono text-2xl font-bold text-orange-600">{order.invoiceNumber ?? order.orderNumber}</h1>
        <span className={`inline-flex px-2.5 py-1 rounded text-xs font-semibold ${SO_STATUS_COLOR[order.status]}`}>
          {order.status.replace('_', ' ')}
        </span>
        {order.status === 'CONFIRMED' && order.fulfillmentStatus === 'SHIPPED' && (
          <span className="inline-flex px-2.5 py-1 rounded text-xs font-semibold bg-amber-100 text-amber-700">
            SHIPPED — NOT YET INVOICED
          </span>
        )}
        <Link href={`/wholesale/customers/${order.customer.id}`} className="text-sm text-gray-600 hover:text-orange-600">
          {order.customer.companyName}
        </Link>
        {editingPo ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              setSavingPo(true)
              try {
                const res = await fetch(`/api/wholesale/orders/${id}`, {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ customerPoNumber: poInput.trim() || null }),
                })
                if (res.ok) {
                  setOrder(prev => prev ? { ...prev, customerPoNumber: poInput.trim() || undefined } : prev)
                  setEditingPo(false)
                  toast.success('Customer PO# updated')
                } else {
                  toast.error('Failed to update PO#')
                }
              } finally { setSavingPo(false) }
            }}
            className="flex items-center gap-1"
          >
            <span className="text-sm text-gray-500">PO#</span>
            <input
              autoFocus
              value={poInput}
              onChange={(e) => setPoInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setEditingPo(false) }}
              placeholder="Enter PO#"
              className="w-32 border border-gray-300 rounded px-2 py-0.5 text-sm font-mono focus:outline-none focus:ring-1 focus:ring-orange-400"
              disabled={savingPo}
            />
            <button type="submit" disabled={savingPo} className="text-green-600 hover:text-green-700">
              <Check size={14} />
            </button>
            <button type="button" onClick={() => setEditingPo(false)} className="text-gray-400 hover:text-gray-600">
              <X size={14} />
            </button>
          </form>
        ) : (
          <button
            onClick={() => { setPoInput(order.customerPoNumber ?? ''); setEditingPo(true) }}
            className="flex items-center gap-1 text-sm text-gray-500 hover:text-orange-600 group"
          >
            {order.customerPoNumber ? (
              <>PO# <span className="font-mono font-medium text-gray-700 group-hover:text-orange-600">{order.customerPoNumber}</span></>
            ) : (
              <span className="text-gray-400 italic">+ Add PO#</span>
            )}
            <Pencil size={12} className="opacity-0 group-hover:opacity-100" />
          </button>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {order.status === 'PENDING_APPROVAL' && (
            <>
              <button onClick={() => router.push(`/wholesale/orders/${order.id}/edit`)}
                className="px-3 py-1.5 bg-gray-100 text-gray-700 rounded text-xs font-medium hover:bg-gray-200">
                Edit
              </button>
              <button onClick={() => transition('CONFIRMED')} disabled={transitioning}
                className="px-3 py-1.5 bg-green-500 text-white rounded text-xs font-medium hover:bg-green-600 disabled:opacity-50">
                {transitioning ? 'Approving…' : 'Approve Order'}
              </button>
              <button onClick={deleteOrder} disabled={deleting}
                className="px-3 py-1.5 bg-red-100 text-red-600 rounded text-xs font-medium hover:bg-red-200 disabled:opacity-50">
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </>
          )}
          {order.status === 'DRAFT' && (
            <>
              <button onClick={() => transition('CONFIRMED')} disabled={transitioning}
                className="px-3 py-1.5 bg-blue-500 text-white rounded text-xs font-medium hover:bg-blue-600 disabled:opacity-50">
                Confirm Order
              </button>
              <button onClick={deleteOrder} disabled={deleting}
                className="px-3 py-1.5 bg-red-100 text-red-600 rounded text-xs font-medium hover:bg-red-200 disabled:opacity-50">
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </>
          )}
          {order.status === 'CONFIRMED' && (
            <>
              <button onClick={() => { if (confirm('Revert to unapproved? This will release all reservations.')) transition('PENDING_APPROVAL') }}
                disabled={transitioning}
                className="px-3 py-1.5 bg-amber-100 text-amber-700 rounded text-xs font-medium hover:bg-amber-200 disabled:opacity-50">
                {transitioning ? 'Reverting…' : 'Revert to Unapproved'}
              </button>
              {order.fulfillmentStatus === 'PENDING' && (
                <button onClick={() => setShowProcessModal(true)}
                  className="px-3 py-1.5 bg-emerald-600 text-white rounded text-xs font-medium hover:bg-emerald-700 flex items-center gap-1">
                  <ClipboardCheck size={12} /> Process to Fulfillment
                </button>
              )}
              {order.fulfillmentStatus === 'SHIPPED' && (
                <button onClick={() => setShowInvoiceModal(true)}
                  className="px-3 py-1.5 bg-yellow-500 text-white rounded text-xs font-medium hover:bg-yellow-600 flex items-center gap-1">
                  Create Invoice
                </button>
              )}
              <button onClick={deleteOrder} disabled={deleting}
                className="px-3 py-1.5 bg-red-100 text-red-600 rounded text-xs font-medium hover:bg-red-200 disabled:opacity-50">
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </>
          )}
          {(order.status === 'INVOICED' || order.status === 'PARTIALLY_PAID') && (
            <>
              <button onClick={() => generateInvoicePDF(order)}
                className="px-3 py-1.5 bg-white border border-gray-200 text-gray-700 rounded text-xs font-medium hover:bg-gray-50">
                Print Invoice
              </button>
              <button onClick={() => setEmailModal(true)}
                className="px-3 py-1.5 bg-white border border-gray-200 text-gray-700 rounded text-xs font-medium hover:bg-gray-50 flex items-center gap-1">
                <Mail size={12} /> Email Invoice
              </button>
            </>
          )}
          {order.status === 'PAID' && (
            <>
              <button onClick={() => generateInvoicePDF(order)}
                className="px-3 py-1.5 bg-white border border-gray-200 text-gray-700 rounded text-xs font-medium hover:bg-gray-50">
                Print Invoice
              </button>
              <button onClick={() => setEmailModal(true)}
                className="px-3 py-1.5 bg-white border border-gray-200 text-gray-700 rounded text-xs font-medium hover:bg-gray-50 flex items-center gap-1">
                <Mail size={12} /> Email Invoice
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: addresses + items + notes */}
        <div className="lg:col-span-2 space-y-4">
          {/* Addresses */}
          <div className="grid grid-cols-2 gap-4">
            {[
              { label: 'Bill To', addr: order.billingAddress },
              { label: 'Ship To', addr: order.shippingAddress },
            ].map(({ label, addr }) => (
              <div key={label} className="bg-white rounded-xl border border-gray-200 p-4 text-sm">
                <p className="text-xs font-semibold text-gray-400 uppercase mb-2">{label}</p>
                {addr ? (
                  <>
                    <p className="font-medium text-gray-700">{order.customer.companyName}</p>
                    <p className="text-gray-600">{addr.addressLine1}</p>
                    {addr.addressLine2 && <p className="text-gray-600">{addr.addressLine2}</p>}
                    <p className="text-gray-600">{addr.city}, {addr.state} {addr.postalCode}</p>
                  </>
                ) : <p className="text-gray-400">—</p>}
              </div>
            ))}
          </div>

          {/* Line items */}
          <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
            <div className="px-5 py-3 border-b border-gray-100 font-semibold text-gray-900 text-sm">Line Items</div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50 text-xs font-medium text-gray-500 uppercase">
                  <th className="text-left px-5 py-2">SKU</th>
                  <th className="text-left px-5 py-2">Description</th>
                  <th className="text-left px-5 py-2">Grade</th>
                  <th className="text-right px-5 py-2">Qty</th>
                  <th className="text-right px-5 py-2">Unit Price</th>
                  <th className="text-right px-5 py-2">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {order.items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-5 py-2 font-mono text-xs text-gray-500">{item.sku ?? '—'}</td>
                    <td className="px-5 py-2">{item.title}</td>
                    <td className="px-5 py-2 text-xs text-gray-600">{item.grade?.grade ?? '—'}</td>
                    <td className="px-5 py-2 text-right">{Number(item.quantity)}</td>
                    <td className="px-5 py-2 text-right">
                      {editingPriceId === item.id ? (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault()
                            const val = parseFloat(priceInput)
                            if (!Number.isFinite(val) || val < 0) { toast.error('Enter a valid price'); return }
                            setSavingPrice(true)
                            try {
                              const res = await fetch(`/api/wholesale/orders/${id}/line-price`, {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ itemId: item.id, unitPrice: val }),
                              })
                              if (res.ok) {
                                setEditingPriceId(null)
                                await load()
                                toast.success('Sale price updated')
                              } else {
                                const j = await res.json().catch(() => ({}))
                                toast.error(j.error ?? 'Failed to update price')
                              }
                            } finally { setSavingPrice(false) }
                          }}
                          className="flex items-center justify-end gap-1"
                        >
                          <input
                            autoFocus
                            type="number"
                            step="0.01"
                            min="0"
                            value={priceInput}
                            onChange={(e) => setPriceInput(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Escape') setEditingPriceId(null) }}
                            className="w-24 border border-gray-300 rounded px-2 py-0.5 text-sm font-mono text-right focus:outline-none focus:ring-1 focus:ring-orange-400"
                            disabled={savingPrice}
                          />
                          <button type="submit" disabled={savingPrice} className="text-green-600 hover:text-green-700"><Check size={14} /></button>
                          <button type="button" onClick={() => setEditingPriceId(null)} className="text-gray-400 hover:text-gray-600"><X size={14} /></button>
                        </form>
                      ) : (order.status === 'INVOICED' || order.status === 'PARTIALLY_PAID' || order.status === 'PAID') ? (
                        <button
                          onClick={() => { setPriceInput(String(Number(item.unitPrice))); setEditingPriceId(item.id) }}
                          className="inline-flex items-center gap-1 group hover:text-orange-600"
                          title="Change sale price"
                        >
                          {fmt(Number(item.unitPrice))}
                          <Pencil size={11} className="opacity-0 group-hover:opacity-100" />
                        </button>
                      ) : (
                        fmt(Number(item.unitPrice))
                      )}
                    </td>
                    <td className="px-5 py-2 text-right font-medium">{fmt(Number(item.total))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Shipping & serial info */}
          {order.fulfillmentStatus === 'SHIPPED' && (
            <div className="bg-white rounded-xl border border-gray-200 p-5 text-sm space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-gray-400 uppercase">
                  <Truck size={13} /> Shipping Details
                </div>
                {order.shipTracking && (
                  <button
                    onClick={fetchTracking}
                    disabled={trackingLoading}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg text-xs font-medium hover:bg-blue-100 disabled:opacity-50 transition-colors"
                  >
                    <RefreshCcw size={11} className={trackingLoading ? 'animate-spin' : ''} />
                    {trackingLoading ? 'Checking…' : 'Track All'}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-4 gap-4">
                <div>
                  <p className="text-xs text-gray-400">Carrier</p>
                  {editingTracking ? (
                    <input
                      value={carrierInput}
                      onChange={(e) => setCarrierInput(e.target.value)}
                      placeholder="Carrier"
                      disabled={savingTracking}
                      className="w-full border border-gray-300 rounded px-2 py-0.5 text-sm focus:outline-none focus:ring-1 focus:ring-orange-400"
                    />
                  ) : (
                    <p className="font-medium text-gray-700">{order.shipCarrier || '—'}</p>
                  )}
                </div>
                <div>
                  <p className="text-xs text-gray-400">Tracking</p>
                  {editingTracking ? (
                    <form onSubmit={async (e) => {
                      e.preventDefault()
                      setSavingTracking(true)
                      try {
                        const res = await fetch(`/api/wholesale/orders/${id}`, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ shipTracking: trackingInput, shipCarrier: carrierInput }),
                        })
                        if (res.ok) {
                          setOrder(prev => prev ? { ...prev, shipTracking: trackingInput.trim() || undefined, shipCarrier: carrierInput.trim() || undefined } : prev)
                          setEditingTracking(false)
                          toast.success('Tracking updated')
                        } else { toast.error('Failed to update tracking') }
                      } finally { setSavingTracking(false) }
                    }} className="flex items-center gap-1">
                      <input
                        autoFocus
                        value={trackingInput}
                        onChange={(e) => setTrackingInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Escape') setEditingTracking(false) }}
                        placeholder="Tracking #"
                        disabled={savingTracking}
                        className="w-full border border-gray-300 rounded px-2 py-0.5 text-sm font-mono focus:outline-none focus:ring-1 focus:ring-orange-400"
                      />
                      <button type="submit" disabled={savingTracking} className="text-green-600 hover:text-green-700">
                        <Check size={14} />
                      </button>
                      <button type="button" onClick={() => setEditingTracking(false)} className="text-gray-400 hover:text-gray-600">
                        <X size={14} />
                      </button>
                    </form>
                  ) : (
                    <button
                      onClick={() => { setTrackingInput(order.shipTracking ?? ''); setCarrierInput(order.shipCarrier ?? ''); setEditingTracking(true) }}
                      className="flex items-center gap-1 font-mono font-medium text-gray-700 hover:text-orange-600 group"
                      title="Edit tracking number / carrier"
                    >
                      {order.shipTracking || <span className="font-sans text-gray-400 italic">+ Add</span>}
                      <Pencil size={11} className="opacity-0 group-hover:opacity-100 text-gray-400" />
                    </button>
                  )}
                </div>
                <div>
                  <p className="text-xs text-gray-400">Shipped</p>
                  <p className="font-medium text-gray-700">
                    {order.shippedAt ? new Date(order.shippedAt).toLocaleDateString() : '—'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-gray-400">Ship Cost</p>
                  {editingShipCost ? (
                    <form onSubmit={async (e) => {
                      e.preventDefault()
                      setSavingShipCost(true)
                      try {
                        const val = parseFloat(shipCostInput) || 0
                        const res = await fetch(`/api/wholesale/orders/${id}`, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ actualShippingCost: val }),
                        })
                        if (res.ok) {
                          setOrder(prev => prev ? { ...prev, actualShippingCost: val } : prev)
                          setEditingShipCost(false)
                          toast.success('Ship cost updated')
                        } else { toast.error('Failed to update ship cost') }
                      } finally { setSavingShipCost(false) }
                    }} className="flex items-center gap-1">
                      <input
                        autoFocus
                        type="number"
                        step="0.01"
                        min="0"
                        value={shipCostInput}
                        onChange={(e) => setShipCostInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Escape') setEditingShipCost(false) }}
                        placeholder="0.00"
                        className="w-20 border border-gray-300 rounded px-2 py-0.5 text-sm font-mono focus:outline-none focus:ring-1 focus:ring-orange-400"
                        disabled={savingShipCost}
                      />
                      <button type="submit" disabled={savingShipCost} className="text-green-600 hover:text-green-700">
                        <Check size={14} />
                      </button>
                      <button type="button" onClick={() => setEditingShipCost(false)} className="text-gray-400 hover:text-gray-600">
                        <X size={14} />
                      </button>
                    </form>
                  ) : (
                    <button
                      onClick={() => { setShipCostInput(String(Number(order.actualShippingCost ?? 0))); setEditingShipCost(true) }}
                      className="flex items-center gap-1 font-medium text-gray-700 hover:text-orange-600 group"
                    >
                      {order.actualShippingCost ? `$${Number(order.actualShippingCost).toFixed(2)}` : <span className="text-gray-400 italic">+ Add</span>}
                      <Pencil size={11} className="opacity-0 group-hover:opacity-100 text-gray-400" />
                    </button>
                  )}
                </div>
              </div>

              {/* Per-piece tracking + live status (one row per box; master for single-piece). */}
              {(() => {
                const pieces = order.wholesaleLabels && order.wholesaleLabels.length
                  ? order.wholesaleLabels.map(l => ({ tn: l.trackingNumber, label: l.serviceLabel }))
                  : (order.shipTracking ? [{ tn: order.shipTracking, label: undefined as string | undefined }] : [])
                if (pieces.length === 0) return null
                const multi = pieces.length > 1
                return (
                  <div className="mt-4">
                    <p className="text-xs text-gray-400 mb-1.5">{multi ? `All Tracking Numbers · ${pieces.length} pieces` : 'Tracking'}</p>
                    <div className="rounded-lg border border-gray-100 divide-y divide-gray-50">
                      {pieces.map((p, i) => {
                        const st = trackingStatus[p.tn]
                        return (
                          <div key={p.tn} className="flex items-center gap-2 flex-wrap px-3 py-2 text-sm">
                            {multi && <span className="inline-flex items-center justify-center min-w-[3.25rem] px-1.5 py-0.5 rounded text-[10px] font-semibold bg-gray-100 text-gray-600">Box {i + 1}</span>}
                            <span className="font-mono font-medium text-gray-700">{p.tn}</span>
                            {p.label && <span className="text-xs text-gray-400">{p.label}</span>}
                            {st?.status && <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-100 text-blue-700">{st.status}</span>}
                            {st?.deliveredAt && (
                              <span className="text-xs font-medium text-green-700">Delivered {new Date(st.deliveredAt).toLocaleDateString()}</span>
                            )}
                            {!st?.deliveredAt && st?.estimatedDelivery && (
                              <span className="text-xs text-gray-500">Est. {new Date(st.estimatedDelivery).toLocaleDateString()}</span>
                            )}
                            {st?.error && (
                              <span className="inline-flex items-center gap-1 text-xs text-amber-600"><AlertCircle size={11} /> {st.error}</span>
                            )}
                            {st?.trackingUrl && (
                              <a href={st.trackingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-xs text-blue-600 hover:text-blue-800 font-medium ml-auto">
                                Track{st.carrier ? ` ${st.carrier}` : ''} <ExternalLink size={10} />
                              </a>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })()}

              {order.serialAssignments && order.serialAssignments.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-gray-400 uppercase mb-2">Assigned Serial Numbers</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {order.serialAssignments.map((sa) => (
                      <div key={sa.id} className="px-2.5 py-1.5 rounded bg-gray-50 border border-gray-100 font-mono text-xs text-gray-700">
                        {sa.inventorySerial.serialNumber}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Notes */}
          {(order.notes || order.internalNotes) && (
            <div className="bg-white rounded-xl border border-gray-200 p-5 text-sm space-y-2">
              {order.notes && (
                <div><p className="text-xs font-semibold text-gray-400 uppercase">Notes</p><p>{order.notes}</p></div>
              )}
              {order.internalNotes && (
                <div><p className="text-xs font-semibold text-gray-400 uppercase">Internal Notes</p><p>{order.internalNotes}</p></div>
              )}
            </div>
          )}
        </div>

        {/* Right: totals + payments */}
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-gray-200 p-5 text-sm space-y-2">
            <div className="flex justify-between">
              <span className="text-gray-500">Subtotal</span>
              <span>{fmt(Number(order.subtotal))}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Tax ({Number(order.taxRate)}%)</span>
              <span>{fmt(Number(order.taxAmt))}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Shipping</span>
              <span>{fmt(Number(order.shippingCost))}</span>
            </div>
            <div className="flex justify-between font-bold text-base border-t border-gray-200 pt-2">
              <span>Total</span>
              <span>{fmt(Number(order.total))}</span>
            </div>
            <div className="flex justify-between text-green-600">
              <span>Paid</span>
              <span>-{fmt(Number(order.paidAmount))}</span>
            </div>
            <div className="flex justify-between font-bold text-orange-600 border-t border-gray-200 pt-2">
              <span>Balance Due</span>
              <span>{fmt(Number(order.balance))}</span>
            </div>
          </div>

          {/* Payments & Credits Applied */}
          {(order.allocations.length > 0 || order.creditMemoAllocations.length > 0) && (
            <div className="bg-white rounded-xl border border-gray-200 p-5 text-sm space-y-3">
              <p className="text-xs font-semibold text-gray-400 uppercase">Payments & Credits Applied</p>
              <div className="space-y-2">
                {order.allocations.map((alloc) => (
                  <div key={alloc.id} className="flex items-center justify-between">
                    <div className="min-w-0">
                      <Link href={`/wholesale/payments/${alloc.payment.id}`} className="text-xs text-orange-600 hover:text-orange-700 font-medium">
                        {alloc.payment.paymentNumber || new Date(alloc.payment.paymentDate).toLocaleDateString()} — {alloc.payment.method.replace('_', ' ')}
                      </Link>
                    </div>
                    <span className="text-xs font-medium text-green-600 ml-2 shrink-0">{fmt(Number(alloc.amount))}</span>
                  </div>
                ))}
                {order.creditMemoAllocations.map((alloc) => (
                  <div key={alloc.id} className="flex items-center justify-between">
                    <div className="min-w-0">
                      <Link href={`/wholesale/credit-memo/${alloc.creditMemo.id}`} className="text-xs text-orange-600 hover:text-orange-700 font-medium">
                        {alloc.creditMemo.memoNumber}
                      </Link>
                      <span className="text-xs text-gray-400 ml-1">Credit</span>
                    </div>
                    <span className="text-xs font-medium text-green-600 ml-2 shrink-0">{fmt(Number(alloc.amount))}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

        </div>
      </div>

      {/* Process to Fulfillment modal */}
      {showProcessModal && <ProcessModal orderId={order.id} orderNumber={order.orderNumber} onClose={() => setShowProcessModal(false)} onProcessed={() => { setShowProcessModal(false); load() }} />}
      {showInvoiceModal && <CreateInvoiceModal order={order} onClose={() => setShowInvoiceModal(false)} onCreated={() => { setShowInvoiceModal(false); load() }} />}
      {emailModal && (
        <EmailDocumentModal
          type="invoice"
          id={order.id}
          defaultEmail={order.customer.email ?? ''}
          label="Invoice"
          onClose={() => setEmailModal(false)}
        />
      )}
    </div>
  )
}

// ─── Create Invoice Modal ────────────────────────────────────────────────────

interface AddonRow { title: string; quantity: string; unitPrice: string }

function CreateInvoiceModal({ order, onClose, onCreated }: {
  order: Order; onClose: () => void; onCreated: () => void
}) {
  const [addons, setAddons] = useState<AddonRow[]>([])
  const [shippingCost, setShippingCost] = useState(String(Number(order.shippingCost)))
  const [notes, setNotes] = useState(order.notes ?? '')
  const [saving, setSaving] = useState(false)

  const fmt = (n: number) => Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

  const existingItemsTotal = order.items
    .filter((i) => !i.isInvoiceAddon)
    .reduce((s, i) => s + Number(i.total), 0)
  const addonsTotal = addons.reduce((s, r) => {
    const q = parseFloat(r.quantity) || 0
    const p = parseFloat(r.unitPrice) || 0
    return s + q * p
  }, 0)
  const shipNum = parseFloat(shippingCost) || 0
  const runningTotal = existingItemsTotal + addonsTotal + shipNum

  function addRow() {
    setAddons((prev) => [...prev, { title: '', quantity: '1', unitPrice: '0' }])
  }
  function removeRow(idx: number) {
    setAddons((prev) => prev.filter((_, i) => i !== idx))
  }
  function updateRow(idx: number, field: keyof AddonRow, value: string) {
    setAddons((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: value } : r)))
  }

  async function handleSubmit() {
    const validAddons = addons.filter((r) => r.title.trim() && parseFloat(r.quantity) > 0 && parseFloat(r.unitPrice) >= 0)
    setSaving(true)
    try {
      const res = await fetch(`/api/wholesale/orders/${order.id}/invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          additionalItems: validAddons.map((r) => ({
            title: r.title.trim(),
            quantity: parseFloat(r.quantity),
            unitPrice: parseFloat(r.unitPrice),
          })),
          shippingCost: shipNum,
          notes: notes.trim() || undefined,
        }),
      })
      if (!res.ok) {
        const data = await res.json()
        toast.error(data.error ?? 'Failed to create invoice')
        return
      }
      toast.success('Invoice created')
      onCreated()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm">Create Invoice</h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{order.orderNumber}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Existing line items (read-only) */}
          <div>
            <p className="text-xs font-semibold text-gray-400 uppercase mb-2">Shipped Items</p>
            <div className="space-y-1">
              {order.items.filter((i) => !i.isInvoiceAddon).map((item) => (
                <div key={item.id} className="flex items-center justify-between text-xs bg-gray-50 rounded px-3 py-2">
                  <div className="flex-1 min-w-0">
                    <span className="font-mono text-gray-500 mr-2">{item.sku ?? '—'}</span>
                    <span className="text-gray-700">{item.title}</span>
                    <span className="text-gray-400 ml-2">x{Number(item.quantity)}</span>
                  </div>
                  <span className="font-medium text-gray-700 ml-3">{fmt(Number(item.total))}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Additional charges */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-gray-400 uppercase">Additional Charges</p>
              <button onClick={addRow} className="flex items-center gap-1 text-xs text-orange-600 hover:text-orange-700 font-medium">
                <Plus size={12} /> Add Row
              </button>
            </div>
            {addons.length === 0 && (
              <p className="text-xs text-gray-400 italic">No additional charges. Click "Add Row" to add.</p>
            )}
            {addons.map((row, idx) => (
              <div key={idx} className="flex items-center gap-2 mb-2">
                <input
                  type="text" placeholder="Title"
                  value={row.title}
                  onChange={(e) => updateRow(idx, 'title', e.target.value)}
                  className="flex-1 border border-gray-200 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-orange-400"
                />
                <input
                  type="number" placeholder="Qty" min="1" step="1"
                  value={row.quantity}
                  onChange={(e) => updateRow(idx, 'quantity', e.target.value)}
                  className="w-16 border border-gray-200 rounded px-2.5 py-1.5 text-xs text-center focus:outline-none focus:ring-1 focus:ring-orange-400"
                />
                <input
                  type="number" placeholder="Price" min="0" step="0.01"
                  value={row.unitPrice}
                  onChange={(e) => updateRow(idx, 'unitPrice', e.target.value)}
                  className="w-24 border border-gray-200 rounded px-2.5 py-1.5 text-xs text-right focus:outline-none focus:ring-1 focus:ring-orange-400"
                />
                <span className="text-xs font-medium text-gray-600 w-20 text-right">
                  {fmt((parseFloat(row.quantity) || 0) * (parseFloat(row.unitPrice) || 0))}
                </span>
                <button onClick={() => removeRow(idx)} className="text-gray-400 hover:text-red-500">
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>

          {/* Shipping cost */}
          <div>
            <label className="block text-xs font-semibold text-gray-400 uppercase mb-1">Shipping Cost</label>
            <input
              type="number" min="0" step="0.01"
              value={shippingCost}
              onChange={(e) => setShippingCost(e.target.value)}
              className="w-40 border border-gray-200 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-orange-400"
            />
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-gray-400 uppercase mb-1">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full border border-gray-200 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-orange-400"
            />
          </div>

          {/* Running total */}
          <div className="bg-gray-50 rounded-lg p-3 text-sm">
            <div className="flex justify-between text-xs text-gray-500">
              <span>Line items</span><span>{fmt(existingItemsTotal)}</span>
            </div>
            {addonsTotal > 0 && (
              <div className="flex justify-between text-xs text-gray-500">
                <span>Additional charges</span><span>{fmt(addonsTotal)}</span>
              </div>
            )}
            <div className="flex justify-between text-xs text-gray-500">
              <span>Shipping</span><span>{fmt(shipNum)}</span>
            </div>
            <div className="flex justify-between font-bold text-gray-900 border-t border-gray-200 mt-2 pt-2">
              <span>Estimated Total</span><span>{fmt(runningTotal)}</span>
            </div>
          </div>
        </div>

        <div className="px-5 py-3 border-t shrink-0 flex gap-2 justify-end">
          <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">
            Cancel
          </button>
          <button onClick={handleSubmit} disabled={saving}
            className="px-4 py-1.5 text-xs bg-yellow-500 text-white rounded-lg hover:bg-yellow-600 disabled:opacity-50 font-medium">
            {saving ? 'Creating…' : 'Create Invoice'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Process Modal ────────────────────────────────────────────────────────────

interface InventoryLocation {
  locationId: string; locationName: string; warehouseName: string
  qty: number; gradeId: string | null; gradeName: string | null
}
interface OrderItemInventory {
  orderItemId: string; sellerSku: string | null; title: string | null
  quantityOrdered: number; productId: string | null; totalQtyAvailable: number
  locations: InventoryLocation[]
}
interface ReservationSelection {
  orderItemId: string; productId: string; locationId: string
  qtyReserved: number; gradeId: string | null
}

function ProcessModal({ orderId, orderNumber, onClose, onProcessed }: {
  orderId: string; orderNumber: string; onClose: () => void; onProcessed: () => void
}) {
  const [inventoryData, setInventoryData] = useState<{ items: OrderItemInventory[] } | null>(null)
  const [loading, setLoading]       = useState(true)
  const [loadErr, setLoadErr]       = useState<string | null>(null)
  const [selections, setSelections] = useState<Record<string, ReservationSelection>>({})
  const [processing, setProcessing] = useState(false)
  const [processErr, setProcessErr] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true); setLoadErr(null)
    fetch(`/api/wholesale/orders/${orderId}/inventory`)
      .then(r => r.ok ? r.json() : r.json().then((j: { error?: string }) => Promise.reject(new Error(j.error ?? String(r.status)))))
      .then((data: { items: OrderItemInventory[] }) => {
        setInventoryData(data)
        const initial: Record<string, ReservationSelection> = {}
        for (const item of data.items) {
          if (!item.productId || item.locations.length === 0) continue
          const best = item.locations.find(l => l.qty >= item.quantityOrdered) ?? item.locations[0]
          initial[item.orderItemId] = {
            orderItemId: item.orderItemId, productId: item.productId,
            locationId: best.locationId, qtyReserved: Math.min(item.quantityOrdered, best.qty),
            gradeId: best.gradeId ?? null,
          }
        }
        setSelections(initial)
      })
      .catch(e => setLoadErr(e instanceof Error ? e.message : 'Failed to load inventory'))
      .finally(() => setLoading(false))
  }, [orderId])

  const allItemsHaveStock = inventoryData?.items.every(item =>
    !item.productId ? false : item.totalQtyAvailable >= item.quantityOrdered
  ) ?? false

  const allSelectionsValid = inventoryData?.items.every(item => {
    if (!item.productId) return false
    const sel = selections[item.orderItemId]
    if (!sel) return false
    const loc = item.locations.find(l => l.locationId === sel.locationId && (l.gradeId ?? '') === (sel.gradeId ?? ''))
    return loc && sel.qtyReserved >= 1 && sel.qtyReserved <= loc.qty
  }) ?? false

  async function handleConfirm() {
    if (!allSelectionsValid) return
    setProcessing(true); setProcessErr(null)
    try {
      const res = await fetch(`/api/wholesale/orders/${orderId}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservations: Object.values(selections) }),
      })
      if (!res.ok) {
        const j = await res.json()
        throw new Error(j.error ?? `HTTP ${res.status}`)
      }
      toast.success('Order processed to fulfillment')
      onProcessed()
    } catch (e) { setProcessErr(e instanceof Error ? e.message : 'Failed to process order') }
    finally { setProcessing(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <ClipboardCheck size={15} className="text-emerald-600" /> Process to Fulfillment
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{orderNumber}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3">
          {loading && <div className="flex items-center gap-2 text-sm text-gray-500 py-4"><RefreshCcw size={13} className="animate-spin" /> Loading inventory…</div>}
          {loadErr && <div className="flex items-start gap-2 p-3 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{loadErr}</div>}
          {!loading && inventoryData && inventoryData.items.map(item => {
            const sel = selections[item.orderItemId]
            const hasProduct = !!item.productId
            const hasStock = item.totalQtyAvailable >= item.quantityOrdered
            return (
              <div key={item.orderItemId} className="rounded-lg border border-gray-200 p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="font-mono text-xs font-semibold text-gray-800">{item.sellerSku ?? '—'}</p>
                    <p className="text-xs text-gray-500 truncate">{item.title ?? '—'}</p>
                    <p className="text-xs text-gray-400 mt-0.5">Qty: <strong>{item.quantityOrdered}</strong></p>
                  </div>
                  {!hasProduct && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-medium shrink-0">No product</span>}
                  {hasProduct && !hasStock && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-medium shrink-0">Out of stock</span>}
                  {hasProduct && hasStock && <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-medium shrink-0">{item.totalQtyAvailable} available</span>}
                </div>
                {hasProduct && item.locations.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-gray-600 flex items-center gap-1"><MapPin size={10} /> Location & Grade</label>
                    <select value={`${sel?.locationId ?? ''}::${sel?.gradeId ?? ''}`} onChange={e => {
                      const [locId, grId] = e.target.value.split('::')
                      const loc = item.locations.find(l => l.locationId === locId && (l.gradeId ?? '') === (grId ?? ''))
                      if (!loc || !item.productId) return
                      setSelections(prev => ({
                        ...prev,
                        [item.orderItemId]: {
                          orderItemId: item.orderItemId, productId: item.productId!,
                          locationId: loc.locationId, qtyReserved: Math.min(prev[item.orderItemId]?.qtyReserved ?? item.quantityOrdered, loc.qty),
                          gradeId: loc.gradeId ?? null,
                        },
                      }))
                    }} className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500">
                      {item.locations.map(loc => (
                        <option key={`${loc.locationId}::${loc.gradeId ?? ''}`} value={`${loc.locationId}::${loc.gradeId ?? ''}`}>
                          {loc.warehouseName} › {loc.locationName}
                          {loc.gradeName ? ` [Grade ${loc.gradeName}]` : ''} — {loc.qty} avail
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-2">
                      <label className="text-xs font-medium text-gray-600">Qty to reserve</label>
                      <input type="number" min={1} max={item.locations.find(l => l.locationId === sel?.locationId && (l.gradeId ?? null) === (sel?.gradeId ?? null))?.qty ?? item.quantityOrdered} value={sel?.qtyReserved ?? item.quantityOrdered}
                        onChange={e => {
                          const v = Math.max(1, parseInt(e.target.value) || 1)
                          setSelections(prev => ({ ...prev, [item.orderItemId]: { ...prev[item.orderItemId], qtyReserved: v } }))
                        }}
                        className="w-16 h-7 rounded border border-gray-300 px-2 text-xs text-center focus:outline-none focus:ring-1 focus:ring-emerald-500" />
                      <span className="text-xs text-gray-400">of {item.quantityOrdered}</span>
                    </div>
                  </div>
                )}
                {hasProduct && item.locations.length === 0 && <p className="text-xs text-gray-500 italic">No inventory found for this SKU.</p>}
              </div>
            )
          })}
        </div>
        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {processErr && <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{processErr}</div>}
          {!allItemsHaveStock && !loading && <div className="flex items-start gap-2 p-2 rounded bg-amber-50 border border-amber-200 text-amber-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />One or more items are out of stock.</div>}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleConfirm} disabled={processing || !allSelectionsValid || !allItemsHaveStock}
              className="px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5">
              {processing ? <><RefreshCcw size={12} className="animate-spin" /> Reserving…</> : 'Reserve & Process'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
