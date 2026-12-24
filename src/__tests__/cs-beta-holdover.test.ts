import { noaaSunsetUtc, NYC_LATITUDE, NYC_LONGITUDE } from '../lib/cs-beta/solar-sunset'
import {
  DEFAULT_HOLDOVER_SETTINGS,
  alreadySentHoldoverForWindow,
  evaluateHoldoverStatus,
  renderHoldoverTemplate,
  weeklyHoldoverWindow,
} from '../lib/cs-beta/holdover'
import { zonedWallParts } from '../lib/cs-beta/timezone'

function et(isoLocalGuess: Date): { weekday: number; hour: number; minute: number; day: number } {
  const w = zonedWallParts(isoLocalGuess, 'America/New_York')
  return { weekday: w.weekday, hour: w.hour, minute: w.minute, day: w.day }
}

describe('NOAA sunset', () => {
  it('matches NYC sunset on Friday Dec 25 2026 within two minutes of 16:34 ET', () => {
    const sunset = noaaSunsetUtc(2026, 12, 25, NYC_LATITUDE, NYC_LONGITUDE)
    expect(sunset).not.toBeNull()
    const wall = zonedWallParts(sunset!, 'America/New_York')
    expect(wall.year).toBe(2026)
    expect(wall.month).toBe(12)
    expect(wall.day).toBe(25)
    const minutes = wall.hour * 60 + wall.minute
    expect(Math.abs(minutes - (16 * 60 + 34))).toBeLessThanOrEqual(2)
  })

  it('matches a summer Friday sunset in EDT', () => {
    // Friday June 19 2026, NYC sunset is about 20:31 EDT.
    const sunset = noaaSunsetUtc(2026, 6, 19, NYC_LATITUDE, NYC_LONGITUDE)
    expect(sunset).not.toBeNull()
    const wall = zonedWallParts(sunset!, 'America/New_York')
    expect(wall.month).toBe(6)
    expect(wall.day).toBe(19)
    const minutes = wall.hour * 60 + wall.minute
    expect(Math.abs(minutes - (20 * 60 + 31))).toBeLessThanOrEqual(3)
  })
})

describe('holdover window evaluation', () => {
  const settings = { ...DEFAULT_HOLDOVER_SETTINGS }

  it('is inactive on Friday more than 2 hours before sundown', () => {
    const sunset = noaaSunsetUtc(2026, 12, 25, NYC_LATITUDE, NYC_LONGITUDE)!
    const before = new Date(sunset.getTime() - 3 * 60 * 60_000)
    const status = evaluateHoldoverStatus({ now: before, settings })
    expect(status.active).toBe(false)
  })

  it('is active on Friday evening after the 2-hour pre-sunset start', () => {
    const sunset = noaaSunsetUtc(2026, 12, 25, NYC_LATITUDE, NYC_LONGITUDE)!
    const evening = new Date(sunset.getTime() - 30 * 60_000)
    const status = evaluateHoldoverStatus({ now: evening, settings })
    expect(status.active).toBe(true)
    expect(status.window?.key).toBe('weekly:2026-12-25')
  })

  it('is active on Saturday', () => {
    const status = evaluateHoldoverStatus({
      now: new Date('2026-12-26T18:00:00.000Z'),
      settings,
    })
    expect(et(status.now).weekday).toBe(6)
    expect(status.active).toBe(true)
  })

  it('is active at Sunday 23:59 ET and inactive at Monday 00:00 ET', () => {
    const sundayLate = evaluateHoldoverStatus({
      now: new Date('2026-12-28T04:59:00.000Z'), // 23:59 EST
      settings,
    })
    expect(sundayLate.active).toBe(true)

    const monday = evaluateHoldoverStatus({
      now: new Date('2026-12-28T05:00:00.000Z'), // 00:00 EST Monday
      settings,
    })
    expect(monday.active).toBe(false)
  })

  it('handles the March 2026 DST weekend', () => {
    // DST starts Sunday March 8 2026. Friday March 6 is still EST.
    const fridayEvening = evaluateHoldoverStatus({
      now: new Date('2026-03-06T22:30:00.000Z'), // 17:30 EST
      settings,
    })
    expect(fridayEvening.active).toBe(true)

    const sundayNight = evaluateHoldoverStatus({
      now: new Date('2026-03-09T03:59:00.000Z'), // 23:59 EDT Sunday
      settings,
    })
    expect(sundayNight.active).toBe(true)

    const monday = evaluateHoldoverStatus({
      now: new Date('2026-03-09T04:00:00.000Z'), // 00:00 EDT Monday
      settings,
    })
    expect(monday.active).toBe(false)
  })

  it('activates a custom holiday window even on a weekday', () => {
    const status = evaluateHoldoverStatus({
      now: new Date('2026-04-02T16:00:00.000Z'),
      settings,
      customWindows: [{
        id: 'passover',
        label: 'Passover',
        startsAt: new Date('2026-04-01T22:00:00.000Z'),
        endsAt: new Date('2026-04-03T03:59:00.000Z'),
      }],
    })
    expect(status.active).toBe(true)
    expect(status.window?.key).toBe('custom:passover')
  })

  it('does not activate when the master switch is off', () => {
    const status = evaluateHoldoverStatus({
      now: new Date('2026-12-26T18:00:00.000Z'),
      settings: { ...settings, enabled: false },
    })
    expect(status.active).toBe(false)
  })

  it('computes a Friday-to-Sunday weekly window', () => {
    const window = weeklyHoldoverWindow(new Date('2026-12-26T18:00:00.000Z'), settings)
    expect(window?.key).toBe('weekly:2026-12-25')
    expect(window!.startsAt.getTime()).toBeLessThan(window!.endsAt.getTime())
  })
})

describe('holdover template rendering', () => {
  const template = DEFAULT_HOLDOVER_SETTINGS.messageTemplate

  it('inserts the buyer name for both placeholder styles', () => {
    expect(renderHoldoverTemplate(template, 'Alex Buyer')).toBe(
      'Hello Alex Buyer, we have received your inquiry, and will respond to you on the next business day.',
    )
    expect(renderHoldoverTemplate("Hello #Customer's Name, we have received your inquiry, and will respond to you on the next business day.", 'Alex Buyer')).toBe(
      'Hello Alex Buyer, we have received your inquiry, and will respond to you on the next business day.',
    )
  })

  it('renders cleanly when the buyer name is missing', () => {
    expect(renderHoldoverTemplate(template, '')).toBe(
      'Hello, we have received your inquiry, and will respond to you on the next business day.',
    )
    expect(renderHoldoverTemplate(template, null)).toBe(
      'Hello, we have received your inquiry, and will respond to you on the next business day.',
    )
  })
})

describe('holdover de-duplication', () => {
  it('treats the same window key as already sent', () => {
    expect(alreadySentHoldoverForWindow('weekly:2026-12-25', 'weekly:2026-12-25')).toBe(true)
    expect(alreadySentHoldoverForWindow('weekly:2026-12-25', 'weekly:2027-01-01')).toBe(false)
    expect(alreadySentHoldoverForWindow(null, 'weekly:2026-12-25')).toBe(false)
  })
})
