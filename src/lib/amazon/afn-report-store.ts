/**
 * Prisma implementation of the AfnSyncStore port, plus the real SP-API Reports
 * adapter. All merge decisions live in afn-report-plan.ts; this file only reads
 * and writes, using batched statements (createMany / one UPDATE ... FROM
 * jsonb_to_recordset per batch) instead of round trips per order.
 */
import axios from 'axios'
import { Prisma, type PrismaClient } from '@prisma/client'
import { prisma as defaultPrisma } from '@/lib/prisma'
import { SpApiClient } from './sp-api'
import type { StagedRow } from './afn-report-parse'
import type { ExistingOrder, ItemInsertPlan, ItemUpdatePlan, OrderUpdatePlan, WorkflowStatus } from './afn-report-plan'
import {
  LeaseLostError,
  type AccountRef, type AfnSyncStore, type AfnSyncTx, type CursorPatch, type CursorState, type NewOrderRow,
  type ReportsApi, type StreamName,
} from './afn-report-sync'

const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 }
const BULK_CHUNK = 500

const centsToDecimal = (c: number | null): Prisma.Decimal | null => (c == null ? null : new Prisma.Decimal(c).dividedBy(100))
const decimalToCents = (d: Prisma.Decimal | null): number | null => (d == null ? null : Math.round(Number(d) * 100))
const centsToText = (c: number | null): string | null => (c == null ? null : (c / 100).toFixed(2))

// ─── Bulk UPDATE helper ──────────────────────────────────────────────────────

type PgType = 'text' | 'timestamp(3)' | 'numeric' | 'integer'
interface BulkCol { name: string; type: PgType; cast?: string }

/**
 * UPDATE <table> SET col = x.col, ... FROM jsonb_to_recordset($json) x WHERE t.id = x.id
 * Table/column names come only from the constant specs below (never user data).
 * Dates are sent as ISO-8601 UTC strings; Postgres reads them into
 * timestamp(3) (without time zone) as UTC wall time, which is how Prisma stores
 * DateTime.
 */
async function bulkUpdate(tx: Prisma.TransactionClient, table: string, cols: BulkCol[], rows: Record<string, unknown>[]) {
  if (rows.length === 0) return
  const set = cols.map(c => `"${c.name}" = x."${c.name}"${c.cast ? `::"${c.cast}"` : ''}`).join(', ')
  const def = ['"id" text', ...cols.map(c => `"${c.name}" ${c.type}`)].join(', ')
  for (let i = 0; i < rows.length; i += BULK_CHUNK) {
    const json = JSON.stringify(rows.slice(i, i + BULK_CHUNK))
    await tx.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} AS t SET ${Prisma.raw(set)} FROM jsonb_to_recordset(${json}::jsonb) AS x(${Prisma.raw(def)}) WHERE t."id" = x."id"`)
  }
}

const ORDER_UPDATE_COLS: BulkCol[] = [
  { name: 'orderStatus', type: 'text' },
  { name: 'workflowStatus', type: 'text', cast: 'OrderWorkflowStatus' },
  { name: 'lastUpdateDate', type: 'timestamp(3)' },
  { name: 'orderTotal', type: 'numeric' },
  { name: 'currency', type: 'text' },
  { name: 'shipmentServiceLevel', type: 'text' },
  { name: 'shippedAt', type: 'timestamp(3)' },
  { name: 'shipToCity', type: 'text' },
  { name: 'shipToState', type: 'text' },
  { name: 'shipToPostal', type: 'text' },
  { name: 'shipToCountry', type: 'text' },
  { name: 'lastSyncedAt', type: 'timestamp(3)' },
]

// sellerSku and asin are intentionally NOT updated (users edit sellerSku).
const ITEM_UPDATE_COLS: BulkCol[] = [
  { name: 'orderItemId', type: 'text' },
  { name: 'title', type: 'text' },
  { name: 'quantityOrdered', type: 'integer' },
  { name: 'quantityShipped', type: 'integer' },
  { name: 'itemPrice', type: 'numeric' },
  { name: 'itemTax', type: 'numeric' },
  { name: 'shippingPrice', type: 'numeric' },
]

const SHIPPED_AT_COLS: BulkCol[] = [{ name: 'shippedAt', type: 'timestamp(3)' }]

const iso = (d: Date | null) => (d ? d.toISOString() : null)

// ─── Transaction port ────────────────────────────────────────────────────────

function makeTx(tx: Prisma.TransactionClient): AfnSyncTx {
  async function lockOrders(accountId: string, ids: string[], afnOnly: boolean) {
    if (ids.length === 0) return
    // Row-lock the orders we are about to read-modify-write so a concurrent
    // writer (UI edit, other sync) can't be overwritten with stale values.
    if (afnOnly) {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "accountId" = ${accountId} AND "orderSource" = 'amazon' AND "fulfillmentChannel" = 'AFN' AND "amazonOrderId" = ANY(${ids}::text[]) ORDER BY "id" FOR UPDATE`
    } else {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "accountId" = ${accountId} AND "orderSource" = 'amazon' AND "amazonOrderId" = ANY(${ids}::text[]) ORDER BY "id" FOR UPDATE`
    }
  }

  return {
    async guardLease(cursorId, owner) {
      const r = await tx.amazonSyncCursor.updateMany({ where: { id: cursorId, leaseOwner: owner }, data: { updatedAt: new Date() } })
      if (r.count !== 1) throw new LeaseLostError(cursorId)
    },

    async loadOrders(accountId, ids): Promise<ExistingOrder[]> {
      if (ids.length === 0) return []
      await lockOrders(accountId, ids, false)
      const rows = await tx.order.findMany({
        where: { accountId, orderSource: 'amazon', amazonOrderId: { in: ids } },
        select: {
          id: true, amazonOrderId: true, fulfillmentChannel: true, orderStatus: true, workflowStatus: true,
          purchaseDate: true, lastUpdateDate: true, orderTotal: true, currency: true, shipmentServiceLevel: true,
          shippedAt: true, shipToCity: true, shipToState: true, shipToPostal: true, shipToCountry: true,
          items: {
            select: {
              id: true, orderItemId: true, asin: true, sellerSku: true, title: true, quantityOrdered: true,
              quantityShipped: true, itemPrice: true, itemTax: true, shippingPrice: true,
            },
          },
        },
      })
      return rows.map(o => ({
        id: o.id,
        amazonOrderId: o.amazonOrderId,
        fulfillmentChannel: o.fulfillmentChannel,
        orderStatus: o.orderStatus,
        workflowStatus: o.workflowStatus as WorkflowStatus,
        purchaseDate: o.purchaseDate,
        lastUpdateDate: o.lastUpdateDate,
        orderTotal: decimalToCents(o.orderTotal),
        currency: o.currency,
        shipmentServiceLevel: o.shipmentServiceLevel,
        shippedAt: o.shippedAt,
        shipToCity: o.shipToCity,
        shipToState: o.shipToState,
        shipToPostal: o.shipToPostal,
        shipToCountry: o.shipToCountry,
        items: o.items.map(it => ({
          id: it.id,
          orderItemId: it.orderItemId,
          asin: it.asin,
          sellerSku: it.sellerSku,
          title: it.title,
          quantityOrdered: it.quantityOrdered,
          quantityShipped: it.quantityShipped,
          itemPrice: decimalToCents(it.itemPrice),
          itemTax: decimalToCents(it.itemTax),
          shippingPrice: decimalToCents(it.shippingPrice),
        })),
      }))
    },

    async loadShipmentDates(accountId, ids) {
      if (ids.length === 0) return new Map()
      const rows = await tx.afnShipmentDate.findMany({ where: { accountId, amazonOrderId: { in: ids } } })
      return new Map(rows.map(r => [r.amazonOrderId, r.shipmentDate]))
    },

    async loadOrdersForShip(accountId, ids) {
      if (ids.length === 0) return []
      await lockOrders(accountId, ids, true)
      return tx.order.findMany({
        where: { accountId, orderSource: 'amazon', fulfillmentChannel: 'AFN', amazonOrderId: { in: ids } },
        select: { id: true, amazonOrderId: true, shippedAt: true },
      })
    },

    async maxOlmNumber() {
      const agg = await tx.order.aggregate({ _max: { olmNumber: true } })
      return agg._max.olmNumber ?? null
    },

    async insertOrders(accountId, rows: NewOrderRow[], now) {
      // No skipDuplicates: an olmNumber collision must abort the batch so it is
      // retried with fresh numbers (skipping would silently drop the order).
      const created = await tx.order.createManyAndReturn({
        data: rows.map(o => ({
          accountId,
          amazonOrderId: o.amazonOrderId,
          orderSource: 'amazon',
          olmNumber: o.olmNumber,
          orderStatus: o.values.orderStatus,
          workflowStatus: o.values.workflowStatus,
          purchaseDate: o.purchaseDate,
          lastUpdateDate: o.values.lastUpdateDate,
          orderTotal: centsToDecimal(o.values.orderTotal),
          currency: o.values.currency,
          fulfillmentChannel: 'AFN',
          shipmentServiceLevel: o.values.shipmentServiceLevel,
          shippedAt: o.values.shippedAt,
          shipToCity: o.values.shipToCity,
          shipToState: o.values.shipToState,
          shipToPostal: o.values.shipToPostal,
          shipToCountry: o.values.shipToCountry,
          lastSyncedAt: now,
        })),
        select: { id: true, amazonOrderId: true },
      })
      return new Map(created.map(c => [c.amazonOrderId, c.id]))
    },

    async updateOrders(rows: OrderUpdatePlan[], now) {
      await bulkUpdate(tx, 'orders', ORDER_UPDATE_COLS, rows.map(r => ({
        id: r.id,
        orderStatus: r.values.orderStatus,
        workflowStatus: r.values.workflowStatus,
        lastUpdateDate: iso(r.values.lastUpdateDate),
        orderTotal: centsToText(r.values.orderTotal),
        currency: r.values.currency,
        shipmentServiceLevel: r.values.shipmentServiceLevel,
        shippedAt: iso(r.values.shippedAt),
        shipToCity: r.values.shipToCity,
        shipToState: r.values.shipToState,
        shipToPostal: r.values.shipToPostal,
        shipToCountry: r.values.shipToCountry,
        lastSyncedAt: iso(now),
      })))
    },

    async insertItems(rows: ItemInsertPlan[]) {
      if (rows.length === 0) return
      await tx.orderItem.createMany({
        data: rows.map(r => ({
          orderId: r.orderId,
          orderItemId: r.values.orderItemId,
          asin: r.values.asin,
          sellerSku: r.values.sellerSku,
          title: r.values.title,
          quantityOrdered: r.values.quantityOrdered,
          quantityShipped: r.values.quantityShipped,
          itemPrice: centsToDecimal(r.values.itemPrice),
          itemTax: centsToDecimal(r.values.itemTax),
          shippingPrice: centsToDecimal(r.values.shippingPrice),
        })),
      })
    },

    async updateItems(rows: ItemUpdatePlan[]) {
      await bulkUpdate(tx, 'order_items', ITEM_UPDATE_COLS, rows.map(r => ({
        id: r.id,
        orderItemId: r.values.orderItemId,
        title: r.values.title,
        quantityOrdered: r.values.quantityOrdered,
        quantityShipped: r.values.quantityShipped,
        itemPrice: centsToText(r.values.itemPrice),
        itemTax: centsToText(r.values.itemTax),
        shippingPrice: centsToText(r.values.shippingPrice),
      })))
    },

    async insertShipmentDates(accountId, rows) {
      if (rows.length === 0) return
      await tx.afnShipmentDate.createMany({ data: rows.map(r => ({ accountId, amazonOrderId: r.amazonOrderId, shipmentDate: r.shipmentDate })) })
    },

    async updateShipmentDates(accountId, rows) {
      // Rare (only when an earlier shipment date turns up), so plain updates.
      for (const r of rows) {
        await tx.afnShipmentDate.update({
          where: { accountId_amazonOrderId: { accountId, amazonOrderId: r.amazonOrderId } },
          data: { shipmentDate: r.shipmentDate },
        })
      }
    },

    async updateOrderShippedAt(rows) {
      await bulkUpdate(tx, 'orders', SHIPPED_AT_COLS, rows.map(r => ({ id: r.id, shippedAt: iso(r.shippedAt) })))
    },

    async updateCursor(cursorId, owner, patch) {
      const r = await tx.amazonSyncCursor.updateMany({ where: { id: cursorId, leaseOwner: owner }, data: patch })
      if (r.count !== 1) throw new LeaseLostError(cursorId)
    },

    async deleteStaged(reportId) {
      await tx.afnReportRow.deleteMany({ where: { reportId } })
    },
  }
}

// ─── Store ───────────────────────────────────────────────────────────────────

export function createPrismaAfnStore(db: PrismaClient = defaultPrisma): AfnSyncStore {
  return {
    async listActiveAccounts(): Promise<AccountRef[]> {
      return db.amazonAccount.findMany({
        where: { isActive: true },
        select: { id: true, sellerId: true, marketplaceId: true },
        orderBy: { createdAt: 'asc' },
      })
    },

    async ensureCursors(pairs: { accountId: string; stream: StreamName }[], seed: Date) {
      if (pairs.length === 0) return
      await db.amazonSyncCursor.createMany({
        data: pairs.map(p => ({ accountId: p.accountId, stream: p.stream, windowStart: seed })),
        skipDuplicates: true,
      })
    },

    async listCursors(accountIds: string[]): Promise<CursorState[]> {
      return db.amazonSyncCursor.findMany({ where: { accountId: { in: accountIds } } })
    },

    async acquireLease(cursorId, owner, now, until) {
      const r = await db.amazonSyncCursor.updateMany({
        where: { id: cursorId, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }, { leaseOwner: owner }] },
        data: { leaseOwner: owner, leaseUntil: until, lastAttemptAt: now },
      })
      if (r.count !== 1) return null
      return db.amazonSyncCursor.findUnique({ where: { id: cursorId } })
    },

    async releaseLease(cursorId, owner) {
      await db.amazonSyncCursor.updateMany({ where: { id: cursorId, leaseOwner: owner }, data: { leaseOwner: null, leaseUntil: null } })
    },

    async updateCursor(cursorId, owner, patch: CursorPatch) {
      const r = await db.amazonSyncCursor.updateMany({ where: { id: cursorId, leaseOwner: owner }, data: patch })
      return r.count === 1
    },

    async recordFailure(cursorId, owner, message, now) {
      await db.amazonSyncCursor.updateMany({
        where: { id: cursorId, leaseOwner: owner },
        data: { consecutiveFailures: { increment: 1 }, lastError: message.slice(0, 2000), lastFailureAt: now },
      })
    },

    async stageRows(reportId, rows: StagedRow<unknown>[]) {
      if (rows.length === 0) return
      await db.afnReportRow.createMany({
        data: rows.map(r => ({ reportId, rowNum: r.rowNum, groupNum: r.groupNum, orderId: r.orderId, payload: r.payload as Prisma.InputJsonValue })),
        skipDuplicates: true,
      })
    },

    async countStaged(reportId) {
      return db.afnReportRow.count({ where: { reportId } })
    },

    async readStaged(reportId, fromGroup, toGroup) {
      const rows = await db.afnReportRow.findMany({
        where: { reportId, groupNum: { gte: fromGroup, lt: toGroup } },
        orderBy: { rowNum: 'asc' },
      })
      return rows.map(r => ({ rowNum: r.rowNum, groupNum: r.groupNum, orderId: r.orderId, payload: r.payload as unknown }))
    },

    async purgeStaged(olderThan, keepReportIds) {
      const r = await db.afnReportRow.deleteMany({
        where: { createdAt: { lt: olderThan }, ...(keepReportIds.length ? { reportId: { notIn: keepReportIds } } : {}) },
      })
      return r.count
    },

    async transaction(fn) {
      return db.$transaction(tx => fn(makeTx(tx)), TX_OPTIONS)
    },
  }
}

// ─── SP-API Reports adapter ──────────────────────────────────────────────────

/** Real Reports API. Retries inside SpApiClient give up rather than sleep past `deadlineMs`. */
export function createSpApiReportsApi(accountId: string, deadlineMs: number): ReportsApi {
  const client = new SpApiClient(accountId, { deadlineMs })
  return {
    async createReport({ reportType, marketplaceId, dataStartTime, dataEndTime }) {
      const r = await client.post<{ reportId?: string }>('/reports/2021-06-30/reports', {
        reportType,
        marketplaceIds: [marketplaceId],
        dataStartTime: dataStartTime.toISOString(),
        dataEndTime: dataEndTime.toISOString(),
      })
      if (!r?.reportId) throw new Error(`createReport(${reportType}) returned no reportId`)
      return r.reportId
    },
    async getReport(reportId) {
      return client.get<{ processingStatus: string; reportDocumentId?: string }>(`/reports/2021-06-30/reports/${encodeURIComponent(reportId)}`)
    },
    async getReportDocument(reportDocumentId) {
      return client.get<{ url: string; compressionAlgorithm?: string }>(`/reports/2021-06-30/documents/${encodeURIComponent(reportDocumentId)}`)
    },
    async download(url, timeoutMs) {
      const res = await axios.get<ArrayBuffer>(url, { responseType: 'arraybuffer', timeout: timeoutMs })
      return Buffer.from(res.data)
    },
  }
}
