import { prisma } from '@/lib/prisma'
import {
  DEFAULT_HOLDOVER_SETTINGS,
  type HoldoverCustomWindow,
  type HoldoverSettings,
  type HoldoverStartMode,
} from './holdover'

const SETTINGS_ID = 'default'

function asStartMode(value: string | null | undefined): HoldoverStartMode {
  return value === 'FIXED' ? 'FIXED' : 'SUNSET'
}

export function settingsFromRow(row: {
  enabled: boolean
  startMode: string
  sunsetOffsetMinutes: number
  timezone: string
  latitude: number
  longitude: number
  startDayOfWeek: number
  startTime: string
  endDayOfWeek: number
  endTime: string
  messageTemplate: string
} | null): HoldoverSettings {
  if (!row) return { ...DEFAULT_HOLDOVER_SETTINGS }
  return {
    enabled: row.enabled,
    startMode: asStartMode(row.startMode),
    sunsetOffsetMinutes: row.sunsetOffsetMinutes,
    timezone: row.timezone || DEFAULT_HOLDOVER_SETTINGS.timezone,
    latitude: row.latitude,
    longitude: row.longitude,
    startDayOfWeek: row.startDayOfWeek,
    startTime: row.startTime,
    endDayOfWeek: row.endDayOfWeek,
    endTime: row.endTime,
    messageTemplate: row.messageTemplate || DEFAULT_HOLDOVER_SETTINGS.messageTemplate,
  }
}

export async function loadHoldoverConfig(): Promise<{
  settings: HoldoverSettings
  customWindows: HoldoverCustomWindow[]
}> {
  const [row, windows] = await Promise.all([
    prisma.csBetaHoldoverSettings.findUnique({ where: { id: SETTINGS_ID } }),
    prisma.csBetaHoldoverCustomWindow.findMany({ orderBy: { startsAt: 'asc' } }),
  ])
  return {
    settings: settingsFromRow(row),
    customWindows: windows.map(w => ({
      id: w.id,
      label: w.label,
      startsAt: w.startsAt,
      endsAt: w.endsAt,
    })),
  }
}

export async function saveHoldoverSettings(settings: HoldoverSettings): Promise<HoldoverSettings> {
  const row = await prisma.csBetaHoldoverSettings.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID, ...settings },
    update: { ...settings },
  })
  return settingsFromRow(row)
}

export async function addHoldoverCustomWindow(input: {
  label: string
  startsAt: Date
  endsAt: Date
}): Promise<HoldoverCustomWindow> {
  const row = await prisma.csBetaHoldoverCustomWindow.create({ data: input })
  return { id: row.id, label: row.label, startsAt: row.startsAt, endsAt: row.endsAt }
}

export async function deleteHoldoverCustomWindow(id: string): Promise<boolean> {
  try {
    await prisma.csBetaHoldoverCustomWindow.delete({ where: { id } })
    return true
  } catch {
    return false
  }
}
