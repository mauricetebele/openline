/**
 * GET /api/auto-process/settings — admin only. Master switch, per package
 * preset rules, shipping-method options and the last run summary.
 * PUT /api/auto-process/settings — admin only.
 *   Body: { enabled?: boolean, presets?: { packagePresetId, included, maxRate, allowedServices }[] }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdmin } from '@/lib/auth-helpers'
import { SETTINGS_ID, getSettingsEnforcingMidnight } from '@/lib/auto-process/settings'

export const dynamic = 'force-dynamic'

async function buildPayload() {
  const settings = await getSettingsEnforcingMidnight()
  const [presets, configs, serviceRows] = await Promise.all([
    prisma.packagePreset.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.autoProcessPresetConfig.findMany(),
    // Real winning-rate service names the rate shop has stored on Amazon orders
    // (presetRateService, e.g. "UPS® Ground", "FedEx 2Day® One Rate").
    prisma.order.groupBy({
      by:      ['presetRateService'],
      where:   { orderSource: 'amazon', presetRateService: { not: null } },
      _count:  { _all: true },
      orderBy: { _count: { presetRateService: 'desc' } },
      take:    60,
    }),
  ])
  const cfgByPreset = new Map(configs.map(c => [c.packagePresetId, c]))

  const serviceCounts = new Map<string, number>()
  for (const r of serviceRows) if (r.presetRateService) serviceCounts.set(r.presetRateService, r._count._all)
  // Keep saved selections selectable even if no order currently uses them.
  for (const c of configs) for (const s of c.allowedServices) if (!serviceCounts.has(s)) serviceCounts.set(s, 0)

  return {
    enabled:   settings.enabled,
    enabledAt: settings.enabledAt?.toISOString() ?? null,
    autoOffAt: settings.autoOffAt?.toISOString() ?? null,
    updatedBy: settings.updatedBy,
    running:   settings.lastRunStatus === 'RUNNING' && settings.lockToken != null,
    lastRun: settings.lastRunStartedAt ? {
      startedAt:  settings.lastRunStartedAt.toISOString(),
      finishedAt: settings.lastRunFinishedAt?.toISOString() ?? null,
      status:     settings.lastRunStatus,
      error:      settings.lastRunError,
      summary:    settings.lastRunSummary,
    } : null,
    presets: presets.map(p => {
      const c = cfgByPreset.get(p.id)
      return {
        packagePresetId: p.id,
        name:            p.name,
        included:        c?.included ?? false,
        maxRate:         c?.maxRate != null ? Number(c.maxRate) : null,
        allowedServices: c?.allowedServices ?? [],
      }
    }),
    serviceOptions: Array.from(serviceCounts, ([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  }
}

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const adminErr = requireAdmin(user)
  if (adminErr) return adminErr

  return NextResponse.json(await buildPayload(), { headers: { 'Cache-Control': 'no-store' } })
}

const bodySchema = z.object({
  enabled: z.boolean().optional(),
  presets: z.array(z.object({
    packagePresetId: z.string().min(1),
    included:        z.boolean(),
    maxRate:         z.number().nonnegative().max(100_000).nullable(),
    allowedServices: z.array(z.string().trim().min(1).max(200)).max(100),
  })).optional(),
})

export async function PUT(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const adminErr = requireAdmin(user)
  if (adminErr) return adminErr

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
  }
  const { enabled, presets } = parsed.data

  // Validate preset ids up front so a stale UI can't create orphan configs.
  if (presets?.length) {
    const ids = Array.from(new Set(presets.map(p => p.packagePresetId)))
    const found = await prisma.packagePreset.count({ where: { id: { in: ids } } })
    if (found !== ids.length) return NextResponse.json({ error: 'Unknown package preset' }, { status: 400 })
  }

  await getSettingsEnforcingMidnight() // ensure the singleton exists
  await prisma.$transaction(async tx => {
    if (presets) {
      for (const p of presets) {
        const data = {
          included:        p.included,
          maxRate:         p.maxRate != null ? new Prisma.Decimal(p.maxRate.toFixed(2)) : null,
          allowedServices: Array.from(new Set(p.allowedServices)),
        }
        await tx.autoProcessPresetConfig.upsert({
          where:  { packagePresetId: p.packagePresetId },
          create: { packagePresetId: p.packagePresetId, ...data },
          update: data,
        })
      }
    }
    if (enabled !== undefined) {
      const current = await tx.autoProcessSettings.findUnique({ where: { id: SETTINGS_ID }, select: { enabled: true } })
      await tx.autoProcessSettings.update({
        where: { id: SETTINGS_ID },
        data: {
          enabled,
          // Turning ON stamps enabledAt — it stays on only until the next
          // midnight America/New_York. Re-saving while ON keeps the stamp.
          ...(enabled && !current?.enabled ? { enabledAt: new Date() } : {}),
          updatedBy: user.email,
        },
      })
    } else {
      await tx.autoProcessSettings.update({ where: { id: SETTINGS_ID }, data: { updatedBy: user.email } })
    }
  })

  return NextResponse.json(await buildPayload())
}
