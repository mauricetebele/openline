/**
 * Repair-vendor movement lock.
 *
 * While a serial is out at a repair vendor on a repair order, it must not be
 * moved / shipped / converted / regraded / assigned anywhere else until it has
 * been received back in through that repair order's receive-units flow
 * (POST /api/repair-orders/[id]/receive, which stamps RepairOrderItem.receivedAt).
 *
 * "At the repair vendor, not yet received back" is defined as a RepairOrderItem
 * for the serial where:
 *   - receivedAt IS NULL                       (not received back yet), AND
 *   - the repair order has been sent out to the vendor, i.e. its status is one
 *     of SHIPPED_OUT / AT_VENDOR / RETURNED / COMPLETED.
 *
 * DRAFT orders have not left (and an outbound label void puts an order back to
 * DRAFT), CANCELLED orders are abandoned, and deleted orders cascade-delete
 * their items — none of those hold a lock. COMPLETED is still included because
 * an order can be hand-flipped to COMPLETED with units that were never received;
 * those units are still physically at the vendor until received.
 *
 * Exempt by design: the repair order's own ship-out / relocate flow
 * (recordRepairShipment → moveSerialsToLocation with ignoreRepairOrderId) and its
 * receive-units flow (which is what lifts the lock).
 */
import { NextResponse } from 'next/server'
import type { Prisma, RepairOrderStatus } from '@prisma/client'

/** Repair-order statuses at which un-received units are considered at the vendor. */
export const REPAIR_LOCK_ORDER_STATUSES: RepairOrderStatus[] = ['SHIPPED_OUT', 'AT_VENDOR', 'RETURNED', 'COMPLETED']

/** Prisma filter for RepairOrderItems that hold a repair-vendor lock. */
export function repairLockItemWhere(excludeRepairOrderId?: string): Prisma.RepairOrderItemWhereInput {
  return {
    receivedAt: null,
    repairOrder: {
      status: { in: REPAIR_LOCK_ORDER_STATUSES },
      ...(excludeRepairOrderId ? { id: { not: excludeRepairOrderId } } : {}),
    },
  }
}

/**
 * Pure in-memory version of repairLockItemWhere(): does this RepairOrderItem
 * (with its order status) hold a repair-vendor lock? Use when items were already
 * loaded (e.g. serial search) so UI badges share the exact lock definition.
 */
export function isRepairLockItem(item: { receivedAt: Date | string | null; repairOrder: { status: RepairOrderStatus } }): boolean {
  return item.receivedAt == null && REPAIR_LOCK_ORDER_STATUSES.includes(item.repairOrder.status)
}

export interface RepairLock {
  serialId: string
  serialNumber: string
  repairOrderId: string
  orderNumber: number
  vendorName: string | null
}

/** Minimal client surface — works with both PrismaClient and a transaction client. */
type Db = Pick<Prisma.TransactionClient, 'repairOrderItem'>

const LOCK_SELECT = {
  inventorySerialId: true,
  inventorySerial: { select: { serialNumber: true } },
  repairOrder: { select: { id: true, orderNumber: true, vendor: { select: { companyName: true } } } },
} as const

type LockRow = {
  inventorySerialId: string
  inventorySerial: { serialNumber: string }
  repairOrder: { id: string; orderNumber: number; vendor: { companyName: string } | null }
}

function toMap(rows: LockRow[]): Map<string, RepairLock> {
  const out = new Map<string, RepairLock>()
  for (const r of rows) {
    if (out.has(r.inventorySerialId)) continue
    out.set(r.inventorySerialId, {
      serialId: r.inventorySerialId,
      serialNumber: r.inventorySerial.serialNumber,
      repairOrderId: r.repairOrder.id,
      orderNumber: r.repairOrder.orderNumber,
      vendorName: r.repairOrder.vendor?.companyName ?? null,
    })
  }
  return out
}

const CHUNK = 5000

/** Repair-vendor locks for the given InventorySerial ids, keyed by serial id. */
export async function findRepairLocks(
  db: Db,
  serialIds: Iterable<string>,
  opts: { excludeRepairOrderId?: string } = {},
): Promise<Map<string, RepairLock>> {
  const ids = Array.from(new Set(Array.from(serialIds).filter(Boolean)))
  const out = new Map<string, RepairLock>()
  for (let i = 0; i < ids.length; i += CHUNK) {
    const rows = await db.repairOrderItem.findMany({
      where: { inventorySerialId: { in: ids.slice(i, i + CHUNK) }, ...repairLockItemWhere(opts.excludeRepairOrderId) },
      select: LOCK_SELECT,
      orderBy: { createdAt: 'desc' },
    }) as unknown as LockRow[]
    toMap(rows).forEach((v, k) => { if (!out.has(k)) out.set(k, v) })
  }
  return out
}

/**
 * Repair-vendor locks for the given serial NUMBERS (case-insensitive), keyed by
 * UPPER-CASED serial number. Use when a route only has the scanned/typed serial.
 */
export async function findRepairLocksBySerialNumber(
  db: Db,
  serialNumbers: Iterable<string>,
): Promise<Map<string, RepairLock>> {
  const sns = Array.from(new Set(Array.from(serialNumbers).map(s => String(s).trim()).filter(Boolean)))
  const out = new Map<string, RepairLock>()
  for (let i = 0; i < sns.length; i += CHUNK) {
    const rows = await db.repairOrderItem.findMany({
      where: {
        inventorySerial: { serialNumber: { in: sns.slice(i, i + CHUNK), mode: 'insensitive' } },
        ...repairLockItemWhere(),
      },
      select: LOCK_SELECT,
      orderBy: { createdAt: 'desc' },
    }) as unknown as LockRow[]
    toMap(rows).forEach(lock => {
      const key = lock.serialNumber.toUpperCase()
      if (!out.has(key)) out.set(key, lock)
    })
  }
  return out
}

/** User-facing message for a single locked serial. */
export function repairLockMessage(lock: Pick<RepairLock, 'serialNumber' | 'orderNumber'>): string {
  return `Serial ${lock.serialNumber} is at the repair vendor on RO-${lock.orderNumber} and cannot be moved until it is received back in through that repair order.`
}

/** User-facing message for one or more locked serials. */
export function repairLocksMessage(locks: Iterable<Pick<RepairLock, 'serialNumber' | 'orderNumber'>>): string {
  const list = Array.from(locks)
  if (list.length === 0) return ''
  if (list.length === 1) return repairLockMessage(list[0])
  const shown = list.slice(0, 5).map(l => `${l.serialNumber} (RO-${l.orderNumber})`).join(', ')
  const more = list.length > 5 ? ` (+${list.length - 5} more)` : ''
  return `${list.length} serials are at the repair vendor and cannot be moved until they are received back in through their repair order: ${shown}${more}.`
}

/** Thrown (typically inside a transaction) when a locked serial would be moved. */
export class RepairLockError extends Error {
  readonly locks: RepairLock[]
  constructor(locks: RepairLock[]) {
    super(repairLocksMessage(locks))
    this.name = 'RepairLockError'
    this.locks = locks
  }
}

/** Throw RepairLockError if any of the serial ids are repair-vendor locked. */
export async function assertNoRepairLocks(
  db: Db,
  serialIds: Iterable<string>,
  opts: { excludeRepairOrderId?: string } = {},
): Promise<void> {
  const locks = await findRepairLocks(db, serialIds, opts)
  if (locks.size > 0) throw new RepairLockError(Array.from(locks.values()))
}

/** Standard 409 response body for locked serials. */
export function repairLockResponse(locks: Iterable<RepairLock> | Map<string, RepairLock>) {
  const list = locks instanceof Map ? Array.from(locks.values()) : Array.from(locks)
  return NextResponse.json({
    error: repairLocksMessage(list),
    code: 'REPAIR_VENDOR_LOCK',
    repairLocks: list.map(l => ({ serialNumber: l.serialNumber, repairOrderId: l.repairOrderId, orderNumber: l.orderNumber })),
  }, { status: 409 })
}

/**
 * Convenience guard for routes: returns a 409 NextResponse if any serial id is
 * locked, otherwise null.
 *   const blocked = await repairLockGuard(prisma, ids); if (blocked) return blocked
 */
export async function repairLockGuard(
  db: Db,
  serialIds: Iterable<string>,
  opts: { excludeRepairOrderId?: string } = {},
) {
  const locks = await findRepairLocks(db, serialIds, opts)
  return locks.size > 0 ? repairLockResponse(locks) : null
}

/** If `e` is a RepairLockError, the matching 409 response; else null. */
export function repairLockErrorResponse(e: unknown) {
  return e instanceof RepairLockError ? repairLockResponse(e.locks) : null
}

/**
 * Locks held by OTHER repair orders on this repair order's not-yet-received
 * units. Used before a repair order is sent out (status change / outbound
 * label) so the same unit can never be "at the vendor" on two orders at once.
 */
export async function findRepairLocksForOrderItems(
  db: Db,
  repairOrderId: string,
): Promise<Map<string, RepairLock>> {
  const items = await db.repairOrderItem.findMany({
    where: { repairOrderId, receivedAt: null },
    select: { inventorySerialId: true },
  })
  return findRepairLocks(db, items.map(i => i.inventorySerialId), { excludeRepairOrderId: repairOrderId })
}
