/**
 * DST-safe America/New_York calendar-day helpers for Auto Process's nightly
 * midnight auto-off. Pure (no DB) so both server and client code can use them.
 *
 * Approach: read the New York wall-clock Y/M/D with Intl.DateTimeFormat, then
 * find the UTC instant whose New York wall time is 00:00:00 on that date by
 * measuring the zone's UTC offset at that instant (Intl again). Works in both
 * EST (UTC-5) and EDT (UTC-4) — US DST transitions happen at 02:00 local, so
 * local midnight always exists exactly once.
 */

const NY_TZ = 'America/New_York'

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: NY_TZ,
  hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
})

interface WallParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

function nyWallParts(d: Date): WallParts {
  const out: Record<string, number> = {}
  for (const p of partsFmt.formatToParts(d)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value)
  }
  return {
    year: out.year, month: out.month, day: out.day,
    hour: out.hour === 24 ? 0 : out.hour, minute: out.minute, second: out.second,
  }
}

/** New York UTC offset (ms) at the given instant: wallTimeAsUTC − instant. EST = −5h, EDT = −4h. */
function nyOffsetMs(instant: number): number {
  const w = nyWallParts(new Date(instant))
  const wallAsUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second)
  return wallAsUtc - Math.floor(instant / 1000) * 1000
}

/** UTC instant of 00:00:00 New York time on the given NY calendar date. */
function nyMidnightOf(year: number, month: number, day: number): Date {
  const wallMidnightAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0)
  // First guess with the offset at the naive instant, then correct once with
  // the offset at the guessed instant (covers a DST change in between).
  let guess = wallMidnightAsUtc - nyOffsetMs(wallMidnightAsUtc)
  guess = wallMidnightAsUtc - nyOffsetMs(guess)
  return new Date(guess)
}

/** Start (00:00:00) of the current calendar day in America/New_York, as a UTC instant. */
export function nyStartOfToday(now: Date = new Date()): Date {
  const w = nyWallParts(now)
  return nyMidnightOf(w.year, w.month, w.day)
}

/** Next 00:00:00 America/New_York after `now`, as a UTC instant. */
export function nyNextMidnight(now: Date = new Date()): Date {
  const w = nyWallParts(now)
  // Date.UTC normalizes day overflow (e.g. Jan 32 → Feb 1).
  const tomorrow = new Date(Date.UTC(w.year, w.month - 1, w.day + 1))
  return nyMidnightOf(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate())
}

/**
 * True when an enabled master switch has expired: it was turned on before
 * today's New York midnight (or has no enabledAt at all).
 */
export function isPastMidnightCutoff(enabledAt: Date | null | undefined, now: Date = new Date()): boolean {
  if (!enabledAt) return true
  return enabledAt.getTime() < nyStartOfToday(now).getTime()
}
