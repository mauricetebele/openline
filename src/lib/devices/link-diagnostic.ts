/**
 * Link a freshly-created device_diagnostics scan to its inventory unit and
 * record the reading on that unit's history.
 *
 * On every scan whose IMEI matches an inventory_serials row (serialNumber stores
 * the IMEI), this:
 *   1. sets device_diagnostics.inventorySerialId (links the scan),
 *   2. copies batteryHealthPct onto the serial (when a reading is present),
 *   3. writes a DIAGNOSTIC_SCAN serial_history row (diagnostics summary + the
 *      check timestamp via createdAt) so it appears on the unit's timeline.
 *
 * Best-effort: any failure is swallowed so it can never break scan ingestion.
 */
import { prisma } from '@/lib/prisma'

export interface DiagnosticForLink {
  id: string
  imei?: string | null
  imei2?: string | null
  batteryHealthPct?: number | null
  batteryCycleCount?: number | null
  batteryFullCapacity?: number | null
  batteryDesignCapacity?: number | null
  iosVersion?: string | null
  activationState?: string | null
}

function buildNote(d: DiagnosticForLink): string {
  const parts: string[] = []
  if (d.batteryHealthPct != null) parts.push(`Battery ${d.batteryHealthPct}%`)
  if (d.batteryCycleCount != null) parts.push(`${d.batteryCycleCount} cycles`)
  if (d.batteryFullCapacity != null && d.batteryDesignCapacity != null) {
    parts.push(`${d.batteryFullCapacity}/${d.batteryDesignCapacity} mAh`)
  }
  if (d.iosVersion) parts.push(`iOS ${d.iosVersion}`)
  if (d.activationState) parts.push(d.activationState)
  return `Diagnostics: ${parts.length ? parts.join(' · ') : 'scan recorded'}`
}

export async function linkDiagnosticToInventory(
  diag: DiagnosticForLink,
  userId: string | null | undefined,
): Promise<void> {
  try {
    const candidates = [diag.imei, diag.imei2].filter(
      (x): x is string => typeof x === 'string' && x.trim().length > 0,
    )
    if (candidates.length === 0) return

    // Match the inventory unit by IMEI (stored in serialNumber). Prefer the
    // in-stock unit if the same IMEI was ever received more than once.
    const serial = await prisma.inventorySerial.findFirst({
      where: { serialNumber: { in: candidates } },
      orderBy: { status: 'asc' }, // SerialStatus: IN_STOCK is defined before OUT_OF_STOCK
      select: { id: true, locationId: true },
    })
    if (!serial) return

    await prisma.$transaction([
      prisma.deviceDiagnostic.update({
        where: { id: diag.id },
        data: { inventorySerialId: serial.id },
      }),
      ...(diag.batteryHealthPct != null
        ? [
            prisma.inventorySerial.update({
              where: { id: serial.id },
              data: { batteryHealthPct: diag.batteryHealthPct },
            }),
          ]
        : []),
      prisma.serialHistory.create({
        data: {
          inventorySerialId: serial.id,
          eventType: 'DIAGNOSTIC_SCAN',
          locationId: serial.locationId,
          userId: userId ?? null,
          notes: buildNote(diag),
        },
      }),
    ])
  } catch (err) {
    console.error('[linkDiagnosticToInventory] failed:', err instanceof Error ? err.message : err)
  }
}
