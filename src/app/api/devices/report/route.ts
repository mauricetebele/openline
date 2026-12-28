/**
 * GET /api/devices/report?q=<IMEI or serial>
 * Consolidated device report: the latest USB scan (identity + battery), the
 * latest on-device functional test run, recent SICKW checks (iCloud/blacklist/
 * carrier/etc.), and the inventory unit's grade — merged into one certificate.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const q = req.nextUrl.searchParams.get('q')?.trim()
  if (!q) return NextResponse.json({ error: 'q (IMEI or serial) required' }, { status: 400 })

  const diagnostic = await prisma.deviceDiagnostic.findFirst({
    where: { OR: [{ imei: q }, { imei2: q }, { serialNumber: q }] },
    orderBy: { createdAt: 'desc' },
  })

  // All identifiers we can match the rest of the report against.
  const ids = Array.from(new Set([q, diagnostic?.imei, diagnostic?.imei2, diagnostic?.serialNumber].filter((x): x is string => !!x)))

  const [test, sickwRows, serial] = await Promise.all([
    prisma.deviceTestResult.findFirst({
      where: { OR: [{ imei: { in: ids } }, { serialNumber: { in: ids } }] },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.sickwCheck.findMany({ where: { imei: { in: ids } }, orderBy: { createdAt: 'desc' }, take: 25 }),
    prisma.inventorySerial.findFirst({
      where: { serialNumber: { in: ids } },
      orderBy: { status: 'asc' },
      select: { serialNumber: true, batteryHealthPct: true, status: true, grade: { select: { grade: true } }, product: { select: { sku: true } } },
    }),
  ])

  // Keep the most recent SICKW result per service.
  const sickwByService = new Map<string, typeof sickwRows[number]>()
  for (const r of sickwRows) if (!sickwByService.has(r.serviceName)) sickwByService.set(r.serviceName, r)

  return NextResponse.json({
    query: q,
    identity: diagnostic ? {
      serialNumber: diagnostic.serialNumber, imei: diagnostic.imei, imei2: diagnostic.imei2, meid: diagnostic.meid,
      marketingName: diagnostic.marketingName, productType: diagnostic.productType, modelNumber: diagnostic.modelNumber,
      regionName: diagnostic.regionName, iosVersion: diagnostic.iosVersion, activationState: diagnostic.activationState,
      scannedAt: diagnostic.createdAt.toISOString(),
    } : null,
    battery: diagnostic ? {
      healthPct: diagnostic.batteryHealthPct, cycleCount: diagnostic.batteryCycleCount,
      designCapacity: diagnostic.batteryDesignCapacity, fullCapacity: diagnostic.batteryFullCapacity,
    } : null,
    functional: test ? {
      overallStatus: test.overallStatus, passCount: test.passCount, failCount: test.failCount, skipCount: test.skipCount,
      appVersion: test.appVersion, testedAt: test.createdAt.toISOString(),
      results: test.results as unknown as { key: string; label?: string; status: string; detail?: string }[],
    } : null,
    sickw: Array.from(sickwByService.values()).map(r => ({ service: r.serviceName, status: r.status, at: r.createdAt.toISOString() })),
    inventory: serial ? { serialNumber: serial.serialNumber, grade: serial.grade?.grade ?? null, batteryHealthPct: serial.batteryHealthPct, status: serial.status, sku: serial.product?.sku ?? null } : null,
  })
}
