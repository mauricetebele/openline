/**
 * GET/PUT /api/cs-beta/holdover — CS Beta holdover control panel settings.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import {
  DEFAULT_HOLDOVER_SETTINGS,
  evaluateHoldoverStatus,
  renderHoldoverTemplate,
  type HoldoverSettings,
} from '@/lib/cs-beta/holdover'
import { loadHoldoverConfig, saveHoldoverSettings } from '@/lib/cs-beta/holdover-store'
import { parseHourMinute } from '@/lib/cs-beta/timezone'

export const dynamic = 'force-dynamic'

const settingsSchema = z.object({
  enabled: z.boolean(),
  startMode: z.enum(['SUNSET', 'FIXED']),
  sunsetOffsetMinutes: z.number().int().min(0).max(24 * 60),
  timezone: z.string().trim().min(1).max(80),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  startDayOfWeek: z.number().int().min(0).max(6),
  startTime: z.string(),
  endDayOfWeek: z.number().int().min(0).max(6),
  endTime: z.string(),
  messageTemplate: z.string().trim().min(1).max(4000),
})

function serializeStatus(settings: HoldoverSettings, customWindows: Awaited<ReturnType<typeof loadHoldoverConfig>>['customWindows']) {
  const status = evaluateHoldoverStatus({ settings, customWindows })
  return {
    enabled: status.enabled,
    active: status.active,
    timezone: status.timezone,
    startsAt: status.displayWindow?.startsAt ?? null,
    endsAt: status.displayWindow?.endsAt ?? null,
    startsAtLabel: status.startsAtLabel,
    endsAtLabel: status.endsAtLabel,
    windowKey: status.window?.key ?? status.displayWindow?.key ?? null,
    windowLabel: status.window?.label ?? status.displayWindow?.label ?? null,
    source: status.window?.source ?? null,
  }
}

export async function GET() {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const { settings, customWindows } = await loadHoldoverConfig()
  return NextResponse.json({
    settings,
    defaults: DEFAULT_HOLDOVER_SETTINGS,
    customWindows,
    status: serializeStatus(settings, customWindows),
    preview: {
      withName: renderHoldoverTemplate(settings.messageTemplate, 'Alex Buyer'),
      withoutName: renderHoldoverTemplate(settings.messageTemplate, ''),
    },
  })
}

export async function PUT(req: NextRequest) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const parsed = settingsSchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }
  if (!parseHourMinute(parsed.data.startTime) || !parseHourMinute(parsed.data.endTime)) {
    return NextResponse.json({ error: 'Start and end times must be HH:MM.' }, { status: 400 })
  }
  try {
    Intl.DateTimeFormat('en-US', { timeZone: parsed.data.timezone })
  } catch {
    return NextResponse.json({ error: 'Unknown timezone.' }, { status: 400 })
  }
  const settings = await saveHoldoverSettings(parsed.data)
  const { customWindows } = await loadHoldoverConfig()
  return NextResponse.json({
    ok: true,
    settings,
    customWindows,
    status: serializeStatus(settings, customWindows),
    preview: {
      withName: renderHoldoverTemplate(settings.messageTemplate, 'Alex Buyer'),
      withoutName: renderHoldoverTemplate(settings.messageTemplate, ''),
    },
  })
}
