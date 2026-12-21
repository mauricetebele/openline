/**
 * "Ship By Today" cutoff shared by the fulfillment grid's dueToday=1 filter
 * (GET /api/orders) and the Auto Process cycle, so both use the exact same
 * definition: latestShipDate earlier than the start of tomorrow in
 * America/Los_Angeles (i.e. due today OR already past due).
 *
 * Returns the exclusive upper bound = Pacific midnight (start of tomorrow PT) as
 * a UTC instant. Amazon stores ship-by as end-of-day Pacific (e.g.
 * 2026-08-13T06:59:59Z = Aug 12 23:59 PDT), so a UTC-midnight bound would be
 * 7-8h too early and wrongly exclude orders due today.
 */
export function pacificStartOfTomorrow(now: Date = new Date()): Date {
  const todayStr = now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const [y, mo, d] = todayStr.split('-').map(Number)
  const guessMs = Date.UTC(y, mo - 1, d + 1)
  const offsetMs =
    new Date(new Date(guessMs).toLocaleString('en-US', { timeZone: 'UTC' })).getTime() -
    new Date(new Date(guessMs).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })).getTime()
  return new Date(guessMs + offsetMs)
}
