/**
 * CS Beta weekend / Shabbat holdover: window evaluation, template rendering,
 * and default settings. Persistence lives in holdover-store.ts.
 */
import { noaaSunsetUtc, NYC_LATITUDE, NYC_LONGITUDE } from './solar-sunset'
import {
  addCalendarDays,
  formatZonedDateTime,
  parseHourMinute,
  zonedWallParts,
  zonedWallTimeToUtc,
} from './timezone'

export const DEFAULT_HOLDOVER_TEMPLATE =
  "Hello {{buyerName}}, we have received your inquiry, and will respond to you on the next business day."

export const DEFAULT_HOLDOVER_TIMEZONE = 'America/New_York'

export type HoldoverStartMode = 'SUNSET' | 'FIXED'

export interface HoldoverSettings {
  enabled: boolean
  startMode: HoldoverStartMode
  sunsetOffsetMinutes: number
  timezone: string
  latitude: number
  longitude: number
  startDayOfWeek: number
  startTime: string
  endDayOfWeek: number
  endTime: string
  messageTemplate: string
}

export interface HoldoverCustomWindow {
  id: string
  label: string
  startsAt: Date
  endsAt: Date
}

export interface HoldoverWindow {
  key: string
  label: string
  startsAt: Date
  endsAt: Date
  source: 'weekly' | 'custom'
}

export interface HoldoverStatus {
  enabled: boolean
  active: boolean
  timezone: string
  now: Date
  window: HoldoverWindow | null
  weeklyWindow: HoldoverWindow | null
  displayWindow: HoldoverWindow | null
  customWindow: HoldoverWindow | null
  startsAtLabel: string | null
  endsAtLabel: string | null
}

export const DEFAULT_HOLDOVER_SETTINGS: HoldoverSettings = {
  enabled: true,
  startMode: 'SUNSET',
  sunsetOffsetMinutes: 120,
  timezone: DEFAULT_HOLDOVER_TIMEZONE,
  latitude: NYC_LATITUDE,
  longitude: NYC_LONGITUDE,
  startDayOfWeek: 5,
  startTime: '16:00',
  endDayOfWeek: 0,
  endTime: '23:59',
  messageTemplate: DEFAULT_HOLDOVER_TEMPLATE,
}

const NAME_PLACEHOLDERS = [/\{\{\s*buyerName\s*\}\}/gi, /#Customer's Name/gi]

export function renderHoldoverTemplate(template: string, buyerName?: string | null): string {
  const name = buyerName?.trim() || ''
  let out = template
  if (name) {
    for (const re of NAME_PLACEHOLDERS) out = out.replace(re, name)
    return out.replace(/[ \t]{2,}/g, ' ').trim()
  }
  for (const re of NAME_PLACEHOLDERS) out = out.replace(re, '')
  out = out.replace(/Hello\s+,/gi, 'Hello,')
  out = out.replace(/Hello\s{2,}/gi, 'Hello ')
  out = out.replace(/[ \t]{2,}/g, ' ')
  out = out.replace(/ +([,.;:!?])/g, '$1')
  return out.trim()
}

function daysUntilWeekday(fromWeekday: number, targetWeekday: number): number {
  return (targetWeekday - fromWeekday + 7) % 7
}

function daysSinceWeekday(fromWeekday: number, targetWeekday: number): number {
  return (fromWeekday - targetWeekday + 7) % 7
}

function endOfMinute(instant: Date): Date {
  return new Date(instant.getTime() + 60_000 - 1)
}

function fridayOnOrBefore(now: Date, timeZone: string): { year: number; month: number; day: number } {
  const wall = zonedWallParts(now, timeZone)
  const back = daysSinceWeekday(wall.weekday, 5)
  return addCalendarDays(wall.year, wall.month, wall.day, -back)
}

export function weeklyHoldoverWindow(now: Date, settings: HoldoverSettings): HoldoverWindow | null {
  const tz = settings.timezone || DEFAULT_HOLDOVER_TIMEZONE
  const endHm = parseHourMinute(settings.endTime) ?? { hour: 23, minute: 59 }

  if (settings.startMode === 'SUNSET') {
    const friday = fridayOnOrBefore(now, tz)
    const sunset = noaaSunsetUtc(friday.year, friday.month, friday.day, settings.latitude, settings.longitude)
    if (!sunset) return null
    const startsAt = new Date(sunset.getTime() - settings.sunsetOffsetMinutes * 60_000)
    const endDelta = daysUntilWeekday(5, settings.endDayOfWeek)
    const endDate = addCalendarDays(friday.year, friday.month, friday.day, endDelta)
    const endsAt = endOfMinute(zonedWallTimeToUtc(
      endDate.year, endDate.month, endDate.day, endHm.hour, endHm.minute, 0, tz,
    ))
    const keyDate = `${friday.year}-${String(friday.month).padStart(2, '0')}-${String(friday.day).padStart(2, '0')}`
    return {
      key: `weekly:${keyDate}`,
      label: 'Weekly holdover',
      startsAt,
      endsAt,
      source: 'weekly',
    }
  }

  const startHm = parseHourMinute(settings.startTime) ?? { hour: 16, minute: 0 }
  const wall = zonedWallParts(now, tz)
  const startBack = daysSinceWeekday(wall.weekday, settings.startDayOfWeek)
  const startDate = addCalendarDays(wall.year, wall.month, wall.day, -startBack)
  let startsAt = zonedWallTimeToUtc(startDate.year, startDate.month, startDate.day, startHm.hour, startHm.minute, 0, tz)
  if (startsAt.getTime() > now.getTime() && startBack === 0) {
    const prev = addCalendarDays(startDate.year, startDate.month, startDate.day, -7)
    startsAt = zonedWallTimeToUtc(prev.year, prev.month, prev.day, startHm.hour, startHm.minute, 0, tz)
  }
  const startWall = zonedWallParts(startsAt, tz)
  const endDelta = daysUntilWeekday(startWall.weekday, settings.endDayOfWeek)
  const endDate = addCalendarDays(startWall.year, startWall.month, startWall.day, endDelta === 0 && (
    endHm.hour < startHm.hour || (endHm.hour === startHm.hour && endHm.minute < startHm.minute)
  ) ? 7 : endDelta)
  const endsAt = endOfMinute(zonedWallTimeToUtc(endDate.year, endDate.month, endDate.day, endHm.hour, endHm.minute, 0, tz))
  const keyDate = `${startWall.year}-${String(startWall.month).padStart(2, '0')}-${String(startWall.day).padStart(2, '0')}`
  return {
    key: `weekly:${keyDate}`,
    label: 'Weekly holdover',
    startsAt,
    endsAt,
    source: 'weekly',
  }
}

function customWindowActive(now: Date, windows: HoldoverCustomWindow[]): HoldoverWindow | null {
  const t = now.getTime()
  const hit = windows.find(w => t >= w.startsAt.getTime() && t <= w.endsAt.getTime())
  if (!hit) return null
  return {
    key: `custom:${hit.id}`,
    label: hit.label,
    startsAt: hit.startsAt,
    endsAt: hit.endsAt,
    source: 'custom',
  }
}

function inWindow(now: Date, window: HoldoverWindow | null): boolean {
  if (!window) return false
  const t = now.getTime()
  return t >= window.startsAt.getTime() && t <= window.endsAt.getTime()
}

export function evaluateHoldoverStatus(opts: {
  now?: Date
  settings: HoldoverSettings
  customWindows?: HoldoverCustomWindow[]
}): HoldoverStatus {
  const now = opts.now ?? new Date()
  const settings = opts.settings
  const tz = settings.timezone || DEFAULT_HOLDOVER_TIMEZONE
  const weekly = weeklyHoldoverWindow(now, settings)
  const custom = customWindowActive(now, opts.customWindows ?? [])
  const weeklyActive = settings.enabled && inWindow(now, weekly)
  const customActive = settings.enabled && !!custom
  const activeWindow = customActive ? custom : weeklyActive ? weekly : null
  let display = activeWindow ?? weekly
  if (!activeWindow && weekly && now.getTime() > weekly.endsAt.getTime()) {
    display = weeklyHoldoverWindow(new Date(weekly.endsAt.getTime() + 5 * 24 * 60 * 60_000), settings)
  }
  return {
    enabled: settings.enabled,
    active: !!activeWindow,
    timezone: tz,
    now,
    window: activeWindow,
    weeklyWindow: weekly,
    displayWindow: display,
    customWindow: custom,
    startsAtLabel: display ? formatZonedDateTime(display.startsAt, tz) : null,
    endsAtLabel: display ? formatZonedDateTime(display.endsAt, tz) : null,
  }
}

export function alreadySentHoldoverForWindow(
  lastHoldoverWindowKey: string | null | undefined,
  windowKey: string,
): boolean {
  return !!lastHoldoverWindowKey && lastHoldoverWindowKey === windowKey
}
