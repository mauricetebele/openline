/**
 * Parsing for the two FBA report streams used by afn-report-sync.ts.
 * Pure functions only (no DB, no network) so they are unit-testable.
 *
 *  - GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL  → AfnOrderRow[]
 *  - GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL           → AfnShipmentRow[]
 *
 * Columns are always looked up by header NAME, never by position. Amazon's
 * docs list an `order-item-id` column for the all-orders report, but sellers
 * report it missing in practice, so it is optional here.
 */
import { gunzipSync } from 'zlib'

// ─── Decoding ────────────────────────────────────────────────────────────────

/**
 * Turn a downloaded report document into text. Handles GZIP (declared or
 * detected by magic bytes) and Amazon's non-UTF-8 flat files: US flat files
 * are often Cp1252, so invalid UTF-8 falls back to windows-1252.
 */
export function decodeReportDocument(raw: Buffer, compressionAlgorithm?: string | null): string {
  let buf = raw
  const looksGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b
  if ((compressionAlgorithm ?? '').toUpperCase() === 'GZIP' || looksGzip) buf = gunzipSync(buf)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    text = new TextDecoder('windows-1252').decode(buf)
  }
  return text.replace(/^﻿/, '')
}

// ─── TSV ─────────────────────────────────────────────────────────────────────

interface Table { headers: Map<string, number>; rows: string[][] }

function parseTsv(text: string): Table {
  const lines = text.split(/\r?\n/)
  const headerLine = lines.shift() ?? ''
  const headers = new Map<string, number>()
  headerLine.split('\t').forEach((h, i) => {
    const key = h.trim().toLowerCase()
    if (key && !headers.has(key)) headers.set(key, i)
  })
  const rows = lines.filter(l => l.trim() !== '').map(l => l.split('\t'))
  return { headers, rows }
}

function hasCol(t: Table, ...names: string[]): boolean {
  return names.some(n => t.headers.has(n))
}

function get(t: Table, row: string[], ...names: string[]): string {
  for (const n of names) {
    const i = t.headers.get(n)
    if (i !== undefined) return (row[i] ?? '').trim()
  }
  return ''
}

/** Money string → integer cents. Blank / unparseable → null (never 0). */
export function toCents(raw: string): number | null {
  if (!raw) return null
  const n = Number(raw.replace(/,/g, ''))
  return Number.isFinite(n) ? Math.round(n * 100) : null
}

function toIso(raw: string): string | null {
  if (!raw) return null
  const d = new Date(raw)
  return isNaN(d.getTime()) ? null : d.toISOString()
}

function requireCols(t: Table, report: string, groups: string[][]) {
  const missing = groups.filter(g => !hasCol(t, ...g)).map(g => g[0])
  if (missing.length) {
    throw new Error(`${report}: required column(s) missing from report header: ${missing.join(', ')}`)
  }
}

// ─── All-orders report ───────────────────────────────────────────────────────

/** One normalized line of the all-orders report (money in integer cents). */
export interface AfnOrderRow {
  orderId: string
  line: number               // 0-based line number in the document (stable sort key)
  orderItemId: string | null // present only if the report has a non-empty order-item-id
  purchaseDate: string | null
  lastUpdated: string | null
  orderStatus: string        // normalized to Orders-API spelling (Canceled)
  shipServiceLevel: string | null
  title: string | null
  sku: string | null
  asin: string | null
  itemStatus: string | null
  quantity: number
  currency: string | null
  itemPrice: number | null
  itemTax: number | null
  shippingPrice: number | null
  shippingTax: number | null
  giftWrapPrice: number | null
  giftWrapTax: number | null
  itemPromo: number | null
  shipPromo: number | null
  shipCity: string | null
  shipState: string | null
  shipPostal: string | null
  shipCountry: string | null
}

/** The report spells it "Cancelled"; the Orders API (and our DB) use "Canceled". */
export function normalizeOrderStatus(s: string): string {
  const v = s.trim()
  if (/^cancell?ed$/i.test(v)) return 'Canceled'
  return v || 'Unknown'
}

export interface ParseStats { totalLines: number; kept: number; skippedMfn: number; skippedNonAmazon: number; skippedInvalid: number }

/**
 * Parse the all-orders report, keeping only FBA rows sold on Amazon:
 *  - fulfillment-channel must be "Amazon" (AFN); "Merchant" (MFN) rows are dropped
 *  - sales-channel "Non-Amazon" (Multi-Channel Fulfillment) rows are dropped so
 *    off-Amazon shipments don't inflate FBA sales
 */
export function parseAllOrdersReport(text: string): { rows: AfnOrderRow[]; stats: ParseStats } {
  const t = parseTsv(text)
  const stats: ParseStats = { totalLines: t.rows.length, kept: 0, skippedMfn: 0, skippedNonAmazon: 0, skippedInvalid: 0 }
  if (t.headers.size === 0 || (t.rows.length === 0 && !hasCol(t, 'amazon-order-id'))) return { rows: [], stats }
  requireCols(t, 'All-orders report', [
    ['amazon-order-id'], ['order-status'], ['fulfillment-channel'], ['purchase-date'],
    ['last-updated-date'], ['asin', 'sku'], ['quantity'], ['item-price'],
  ])
  const rows: AfnOrderRow[] = []
  t.rows.forEach((r, line) => {
    const orderId = get(t, r, 'amazon-order-id')
    if (!orderId) { stats.skippedInvalid++; return }
    const channel = get(t, r, 'fulfillment-channel').toLowerCase()
    if (channel !== 'amazon' && channel !== 'afn') { stats.skippedMfn++; return }
    if (get(t, r, 'sales-channel').toLowerCase() === 'non-amazon') { stats.skippedNonAmazon++; return }
    const qty = parseInt(get(t, r, 'quantity', 'quantity-purchased'), 10)
    rows.push({
      orderId,
      line,
      orderItemId: get(t, r, 'order-item-id', 'amazon-order-item-id') || null,
      purchaseDate: toIso(get(t, r, 'purchase-date')),
      lastUpdated: toIso(get(t, r, 'last-updated-date')),
      orderStatus: normalizeOrderStatus(get(t, r, 'order-status')),
      shipServiceLevel: get(t, r, 'ship-service-level') || null,
      title: get(t, r, 'product-name') || null,
      sku: get(t, r, 'sku') || null,
      asin: get(t, r, 'asin') || null,
      itemStatus: get(t, r, 'item-status') || null,
      quantity: Number.isFinite(qty) && qty >= 0 ? qty : 0,
      currency: get(t, r, 'currency') || null,
      itemPrice: toCents(get(t, r, 'item-price')),
      itemTax: toCents(get(t, r, 'item-tax')),
      shippingPrice: toCents(get(t, r, 'shipping-price')),
      shippingTax: toCents(get(t, r, 'shipping-tax')),
      giftWrapPrice: toCents(get(t, r, 'gift-wrap-price')),
      giftWrapTax: toCents(get(t, r, 'gift-wrap-tax')),
      itemPromo: toCents(get(t, r, 'item-promotion-discount')),
      shipPromo: toCents(get(t, r, 'ship-promotion-discount')),
      shipCity: get(t, r, 'ship-city') || null,
      shipState: get(t, r, 'ship-state') || null,
      shipPostal: get(t, r, 'ship-postal-code') || null,
      shipCountry: get(t, r, 'ship-country') || null,
    })
    stats.kept++
  })
  return { rows, stats }
}

// ─── Amazon Fulfilled Shipments report ───────────────────────────────────────

/** Earliest shipment date for one order (aggregated over all its shipment lines). */
export interface AfnShipmentRow { orderId: string; shipmentDate: string }

export function parseShipmentsReport(text: string): { rows: AfnShipmentRow[]; stats: ParseStats } {
  const t = parseTsv(text)
  const stats: ParseStats = { totalLines: t.rows.length, kept: 0, skippedMfn: 0, skippedNonAmazon: 0, skippedInvalid: 0 }
  if (t.headers.size === 0 || (t.rows.length === 0 && !hasCol(t, 'amazon-order-id'))) return { rows: [], stats }
  requireCols(t, 'Fulfilled-shipments report', [['amazon-order-id'], ['shipment-date']])
  const earliest = new Map<string, number>()
  for (const r of t.rows) {
    const orderId = get(t, r, 'amazon-order-id')
    const ship = toIso(get(t, r, 'shipment-date'))
    if (!orderId || !ship) { stats.skippedInvalid++; continue }
    if (get(t, r, 'sales-channel').toLowerCase() === 'non-amazon') { stats.skippedNonAmazon++; continue }
    const fc = get(t, r, 'fulfillment-channel').toLowerCase()
    if (fc && fc !== 'afn' && fc !== 'amazon') { stats.skippedMfn++; continue }
    const ms = Date.parse(ship)
    const prev = earliest.get(orderId)
    if (prev === undefined || ms < prev) earliest.set(orderId, ms)
    stats.kept++
  }
  const rows = Array.from(earliest.entries())
    .map(([orderId, ms]) => ({ orderId, shipmentDate: new Date(ms).toISOString() }))
  return { rows, stats }
}

// ─── Staging layout ──────────────────────────────────────────────────────────

export interface StagedRow<P> { rowNum: number; groupNum: number; orderId: string; payload: P }

/**
 * Sort rows so each order's rows are contiguous, then number them. Every row of
 * one order gets the same groupNum, so ingestion can take whole orders by
 * groupNum range and never split an order across transactions. Deterministic:
 * the same document always yields the same numbering (re-staging is idempotent).
 */
export function layoutForStaging<P extends { orderId: string }>(rows: P[], tiebreak: (p: P) => number): { staged: StagedRow<P>[]; totalGroups: number } {
  const sorted = [...rows].sort((a, b) =>
    a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : tiebreak(a) - tiebreak(b))
  let group = -1
  let prev: string | null = null
  const staged = sorted.map((p, rowNum) => {
    if (p.orderId !== prev) { group++; prev = p.orderId }
    return { rowNum, groupNum: group, orderId: p.orderId, payload: p }
  })
  return { staged, totalGroups: group + 1 }
}
