/**
 * POST /api/devices/functional-results   (Authorization: Bearer <agent token>)
 * The on-device iPhone test app's results, relayed after the station auto-installs
 * and launches it. Stores a DeviceTestResult, links it to the matching inventory
 * unit (by IMEI/serial), and records a history event so the functional test shows
 * on the unit timeline alongside the USB battery/identity scan.
 *
 * Body: { udid?, serialNumber?, imei?, platform?, appVersion?,
 *         results: [{ key, label, status: 'pass'|'fail'|'skip', detail? }] }
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

interface TestItem { key: string; label?: string; status: 'pass' | 'fail' | 'skip'; detail?: string }

export async function POST(req: NextRequest) {
  const auth = req.headers.get('authorization') ?? ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!token) return NextResponse.json({ error: 'Missing agent token' }, { status: 401 })
  const tokenRow = await prisma.deviceAgentToken.findUnique({ where: { token } })
  if (!tokenRow) return NextResponse.json({ error: 'Invalid agent token' }, { status: 401 })

  const b = (await req.json().catch(() => ({}))) as {
    udid?: string; serialNumber?: string; imei?: string; platform?: string; appVersion?: string; results?: TestItem[]
  }
  const results = Array.isArray(b.results) ? b.results : []
  if (results.length === 0) return NextResponse.json({ error: 'No results provided' }, { status: 400 })

  const passCount = results.filter(r => r.status === 'pass').length
  const failCount = results.filter(r => r.status === 'fail').length
  const skipCount = results.filter(r => r.status === 'skip').length
  const overallStatus = failCount > 0 ? 'FAIL' : passCount > 0 ? 'PASS' : 'INCOMPLETE'

  // Match the inventory unit by IMEI (stored in serialNumber) or serial.
  const candidates = [b.imei, b.serialNumber].filter((x): x is string => !!x && x.trim().length > 0)
  const serial = candidates.length
    ? await prisma.inventorySerial.findFirst({
        where: { serialNumber: { in: candidates } },
        orderBy: { status: 'asc' },
        select: { id: true, locationId: true },
      })
    : null

  const created = await prisma.deviceTestResult.create({
    data: {
      udid: b.udid ?? null,
      serialNumber: b.serialNumber ?? null,
      imei: b.imei ?? null,
      platform: b.platform === 'android' ? 'android' : 'ios',
      appVersion: b.appVersion ?? null,
      overallStatus, passCount, failCount, skipCount,
      results: results as unknown as object,
      scannedByUserId: tokenRow.userId,
      inventorySerialId: serial?.id ?? null,
    },
  })

  // Timeline note (best-effort): "Functional test: 18/20 passed — failed: Speaker, Front camera".
  if (serial) {
    const failed = results.filter(r => r.status === 'fail').map(r => r.label || r.key)
    const note = `Functional test: ${passCount}/${passCount + failCount} passed`
      + (failed.length ? ` — failed: ${failed.join(', ')}` : '')
    await prisma.serialHistory.create({
      data: { inventorySerialId: serial.id, eventType: 'DIAGNOSTIC_SCAN', locationId: serial.locationId, userId: tokenRow.userId, notes: note },
    }).catch(() => {})
  }
  await prisma.deviceAgentToken.update({ where: { id: tokenRow.id }, data: { lastSeenAt: new Date() } }).catch(() => {})

  return NextResponse.json({ ok: true, id: created.id, overallStatus, passCount, failCount, skipCount, linked: !!serial })
}
