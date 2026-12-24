/**
 * NOAA solar sunset (pure math, no network). Based on the NOAA Solar Calculator
 * equations: fractional year → equation of time + declination → hour angle at
 * zenith 90.833° → UTC minutes of sunset.
 *
 * Longitude is degrees, positive east of Greenwich (NYC ≈ -74.0060).
 */

const DEG = Math.PI / 180

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function dayOfYear(year: number, month: number, day: number): number {
  const lengths = [0, 31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  let n = day
  for (let m = 1; m < month; m++) n += lengths[m]
  return n
}

function fractionalYear(year: number, month: number, day: number, hourUtc: number): number {
  const days = isLeapYear(year) ? 366 : 365
  return (2 * Math.PI / days) * (dayOfYear(year, month, day) - 1 + (hourUtc - 12) / 24)
}

function equationOfTimeMinutes(gamma: number): number {
  return 229.18 * (
    0.000075
    + 0.001868 * Math.cos(gamma)
    - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma)
    - 0.040849 * Math.sin(2 * gamma)
  )
}

function solarDeclinationRad(gamma: number): number {
  return 0.006918
    - 0.399912 * Math.cos(gamma)
    + 0.070257 * Math.sin(gamma)
    - 0.006758 * Math.cos(2 * gamma)
    + 0.000907 * Math.sin(2 * gamma)
    - 0.002697 * Math.cos(3 * gamma)
    + 0.00148 * Math.sin(3 * gamma)
}

/**
 * UTC instant of sunset on the given civil date at lat/lon.
 * Returns null for polar day/night when the sun does not set.
 *
 * NOAA's published formula evaluates γ at local solar noon. We iterate once
 * using the first sunset estimate so DST and date-line dates stay accurate.
 */
export function noaaSunsetUtc(
  year: number,
  month: number,
  day: number,
  latitude: number,
  longitude: number,
): Date | null {
  const lat = latitude * DEG
  let hourUtc = 12
  let sunsetMinutes: number | null = null

  for (let i = 0; i < 3; i++) {
    const gamma = fractionalYear(year, month, day, hourUtc)
    const eqtime = equationOfTimeMinutes(gamma)
    const decl = solarDeclinationRad(gamma)
    const zenith = 90.833 * DEG
    const cosHa = (Math.cos(zenith) / (Math.cos(lat) * Math.cos(decl))) - Math.tan(lat) * Math.tan(decl)
    if (cosHa < -1 || cosHa > 1) return null
    const haSunset = -Math.acos(cosHa) / DEG
    sunsetMinutes = 720 - 4 * (longitude + haSunset) - eqtime
    hourUtc = sunsetMinutes / 60
  }

  if (sunsetMinutes == null || !Number.isFinite(sunsetMinutes)) return null
  const utcMidnight = Date.UTC(year, month - 1, day, 0, 0, 0)
  return new Date(utcMidnight + sunsetMinutes * 60_000)
}

export const NYC_LATITUDE = 40.7128
export const NYC_LONGITUDE = -74.0060
