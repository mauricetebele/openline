/**
 * Ship-date helpers. A carrier ship date must never be in the past, or
 * ShipStation/Amazon reject the purchase with "Invalid Ship Date". The grid
 * captures the ship date once at mount, so a tab left open overnight sends
 * yesterday's date — these clamp it on the server so a stale date can't bake a
 * past ship date into a rate or label.
 */

/** Today's calendar date (YYYY-MM-DD) in the warehouse timezone (ET). */
export function warehouseToday(): string {
  // en-CA renders as YYYY-MM-DD; the timeZone makes it the warehouse's local date.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
}

/**
 * Clamp a ship date to today-or-later (warehouse tz). A missing, malformed, or
 * past date becomes today. Returns YYYY-MM-DD.
 */
export function clampShipDate(d?: string | null): string {
  const today = warehouseToday()
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= today ? d : today
}
