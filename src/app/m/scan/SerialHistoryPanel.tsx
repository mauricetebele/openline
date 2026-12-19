'use client'

import { ArrowRightLeft, Clock, Hash, ShoppingCart, Tag } from 'lucide-react'

export interface HistoryEvent {
  id: string
  eventType: string
  createdAt: string
  notes: string | null
  receipt: { id: string; receivedAt: string } | null
  purchaseOrder: { id: string; poNumber: number; vendor: { name: string } } | null
  order: {
    id: string
    olmNumber: number | null
    amazonOrderId: string
    orderSource: string
    shipToName: string | null
    shipToCity: string | null
    shipToState: string | null
    label: { trackingNumber: string; carrier: string | null; serviceCode: string | null; shipmentCost: string | null } | null
  } | null
  salesOrder: {
    id: string
    orderNumber: string
    shipCarrier: string | null
    shipTracking: string | null
    customer: { companyName: string } | null
  } | null
  location: { name: string; warehouse: { name: string } } | null
  fromLocation: { name: string; warehouse: { name: string } } | null
  fromProduct: { id: string; description: string; sku: string } | null
  toProduct: { id: string; description: string; sku: string } | null
}

export interface LookupSerial {
  id: string
  serialNumber: string
  status: string
  binLocation: string | null
  trgId: string | null
  note: string | null
  product: { description: string; sku: string }
  grade: { id: string; grade: string } | null
  location: { name: string; warehouse: { name: string } }
  history: HistoryEvent[]
  repairLock?: { repairOrderId: string; orderNumber: number; vendorName: string | null } | null
}

export interface PartialMatch {
  id: string
  serialNumber: string
  status: string
  product: { description: string; sku: string }
  grade: { id: string; grade: string } | null
  location: { name: string; warehouse: { name: string } }
}

const STATUS_LABEL: Record<string, string> = {
  IN_STOCK: 'In Stock',
  OUT_OF_STOCK: 'Out of Stock',
}

const EVENT_LABEL: Record<string, string> = {
  PO_RECEIPT: 'PO Receipt',
  LOCATION_MOVE: 'Location Move',
  SKU_CONVERSION: 'SKU Conversion',
  SALE: 'Sale',
  ASSIGNED: 'Assigned',
  UNASSIGNED: 'Unassigned',
  BIN_ASSIGNED: 'Bin Location Assigned',
  NOTE_ADDED: 'Serial Note Populated',
  MANUAL_ADD: 'Manual Inventory Add',
  MANUAL_REMOVE: 'Manual Inventory Remove',
  REPAIR_SHIPPED: 'Shipped to Repair Vendor',
  REPAIR_RETURNED: 'Returned from Repair Vendor',
  DIAGNOSTIC_SCAN: 'Diagnostics Check',
}

function statusBadge(serial: LookupSerial) {
  if (serial.repairLock) return { label: 'At Repair Vendor', color: 'bg-blue-100 text-blue-700' }
  if (serial.status === 'IN_STOCK') return { label: STATUS_LABEL.IN_STOCK, color: 'bg-green-100 text-green-700' }
  return { label: STATUS_LABEL[serial.status] ?? serial.status, color: 'bg-gray-100 text-gray-500' }
}

function formatWhen(iso: string) {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  })
}

export default function SerialHistoryPanel({ serial }: { serial: LookupSerial }) {
  const badge = statusBadge(serial)
  const history = [...serial.history].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-2xl p-4 shadow-sm space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-mono text-base font-bold text-gray-900 break-all">{serial.serialNumber}</p>
            <p className="text-sm font-semibold text-gray-800 mt-0.5">{serial.product.sku}</p>
            <p className="text-[12px] text-gray-500 leading-snug">{serial.product.description}</p>
          </div>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.color}`}>
            {badge.label}
          </span>
        </div>
        <p className="text-xs text-gray-500">
          {serial.location.warehouse.name} / {serial.location.name}
          {serial.grade ? ` · Grade ${serial.grade.grade.replace(/^Grade\s*/i, '')}` : ''}
        </p>
        <p className="text-xs text-gray-500">
          Bin: <span className="font-mono font-medium text-gray-700">{serial.binLocation ?? '—'}</span>
        </p>
        {serial.trgId && (
          <p className="inline-flex items-center gap-1.5 text-xs text-sky-700 bg-sky-50 border border-sky-200 rounded-lg px-2 py-1">
            <Hash size={12} /> TRG ID: <span className="font-mono font-semibold">{serial.trgId}</span>
          </p>
        )}
        {serial.note && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 whitespace-pre-wrap">
            {serial.note}
          </p>
        )}
      </div>

      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 flex items-center gap-1.5 mb-2 px-0.5">
          <Clock size={11} /> History ({history.length} event{history.length !== 1 ? 's' : ''})
        </p>
        {history.length === 0 ? (
          <p className="text-xs text-gray-400 italic px-0.5">No history recorded for this serial number</p>
        ) : (
          <div className="space-y-2">
            {history.map((event, ei) => (
              <div key={event.id} className="relative pl-5">
                {ei < history.length - 1 && (
                  <span className="absolute left-[8px] top-5 bottom-0 w-px bg-gray-200" />
                )}
                <span className="absolute left-0.5 top-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-amazon-blue flex items-center justify-center">
                  <span className="w-1.5 h-1.5 rounded-full bg-amazon-blue" />
                </span>
                <div className="bg-white rounded-xl border border-gray-200 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    {event.eventType === 'LOCATION_MOVE' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 px-2 py-0.5 text-xs font-medium">
                        <ArrowRightLeft size={10} /> Location Move
                      </span>
                    ) : event.eventType === 'SKU_CONVERSION' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 text-purple-700 border border-purple-200 px-2 py-0.5 text-xs font-medium">
                        <Tag size={10} /> SKU Conversion
                      </span>
                    ) : event.eventType === 'SALE' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 text-orange-700 border border-orange-200 px-2 py-0.5 text-xs font-medium">
                        <ShoppingCart size={10} /> Sale
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 text-xs font-medium">
                        {EVENT_LABEL[event.eventType] ?? event.eventType}
                      </span>
                    )}
                    <span className="text-[11px] text-gray-400 shrink-0">{formatWhen(event.createdAt)}</span>
                  </div>
                  <div className="space-y-0.5 text-xs text-gray-600">
                    {event.eventType === 'LOCATION_MOVE' ? (
                      <>
                        {event.fromLocation && (
                          <p>From: <span className="font-medium text-gray-800">{event.fromLocation.warehouse.name} / {event.fromLocation.name}</span></p>
                        )}
                        {event.location && (
                          <p>To: <span className="font-medium text-gray-800">{event.location.warehouse.name} / {event.location.name}</span></p>
                        )}
                      </>
                    ) : event.eventType === 'SKU_CONVERSION' ? (
                      <>
                        {event.fromProduct && (
                          <p>From: <span className="font-mono font-medium text-gray-800">{event.fromProduct.sku}</span></p>
                        )}
                        {event.toProduct && (
                          <p>To: <span className="font-mono font-medium text-gray-800">{event.toProduct.sku}</span></p>
                        )}
                      </>
                    ) : event.eventType === 'SALE' ? (
                      <>
                        {event.salesOrder ? (
                          <>
                            <p>Wholesale Order: <span className="font-semibold font-mono text-gray-800">{event.salesOrder.orderNumber}</span></p>
                            <p>Customer: <span className="font-medium text-gray-800">{event.salesOrder.customer?.companyName ?? '—'}</span></p>
                            {event.salesOrder.shipTracking && (
                              <p>Tracking: <span className="font-mono font-medium text-gray-800">{event.salesOrder.shipTracking}</span></p>
                            )}
                          </>
                        ) : event.order ? (
                          <>
                            {event.order.olmNumber && (
                              <p>OLM #: <span className="font-semibold font-mono text-gray-800">OLM-{event.order.olmNumber}</span></p>
                            )}
                            <p>
                              {event.order.orderSource === 'backmarket' ? 'BackMarket #:' : 'Amazon #:'}{' '}
                              <span className="font-semibold font-mono text-gray-800">{event.order.amazonOrderId}</span>
                            </p>
                            {event.order.shipToName && (
                              <p>Buyer: <span className="font-medium text-gray-800">{event.order.shipToName}</span></p>
                            )}
                            {event.order.label && (
                              <p>Tracking: <span className="font-mono font-medium text-gray-800">{event.order.label.trackingNumber}</span></p>
                            )}
                          </>
                        ) : null}
                      </>
                    ) : (
                      <>
                        {event.purchaseOrder && (
                          <p>
                            PO: <span className="font-semibold text-gray-800">PO{event.purchaseOrder.poNumber}</span>
                            {' · '}{event.purchaseOrder.vendor.name}
                          </p>
                        )}
                        {event.location && (
                          <p>Location: <span className="font-medium text-gray-800">{event.location.warehouse.name} / {event.location.name}</span></p>
                        )}
                        {event.notes && !event.purchaseOrder && (
                          <p className="text-gray-500 italic">{event.notes}</p>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
