import { canAccessCsBeta, canAccessCsBetaAlerts, isCsBetaAlertsPath, rolesFromCookieValues } from '../lib/cs-beta/access'
import { parseEscalationNote } from '../lib/cs-beta/escalation'

describe('CS Beta access', () => {
  it('reads the multi-role cookie and falls back to the primary role', () => {
    expect(rolesFromCookieValues('EMPLOYEE,MARKETPLACE_CS', 'EMPLOYEE')).toEqual(['EMPLOYEE', 'MARKETPLACE_CS'])
    expect(rolesFromCookieValues(undefined, 'ADMIN')).toEqual(['ADMIN'])
    expect(rolesFromCookieValues('', 'MARKETPLACE_CS')).toEqual(['MARKETPLACE_CS'])
    expect(rolesFromCookieValues(undefined, undefined)).toEqual([])
  })

  it('allows ADMIN and MARKETPLACE_CS on any held role', () => {
    expect(canAccessCsBeta(['ADMIN'])).toBe(true)
    expect(canAccessCsBeta(['MARKETPLACE_CS'])).toBe(true)
    expect(canAccessCsBeta(['EMPLOYEE', 'MARKETPLACE_CS'])).toBe(true)
    expect(canAccessCsBeta(['RESOLUTION_PROVIDER', 'MARKETPLACE_CS'])).toBe(true)
    expect(canAccessCsBeta(['ADMIN', 'EMPLOYEE'])).toBe(true)
  })

  it('hides CS Beta from users without those roles', () => {
    expect(canAccessCsBeta(['EMPLOYEE'])).toBe(false)
    expect(canAccessCsBeta(['REVIEWER'])).toBe(false)
    expect(canAccessCsBeta(['CLIENT'])).toBe(false)
    expect(canAccessCsBeta([])).toBe(false)
  })

  it('limits CS Beta alerts to ADMIN', () => {
    expect(canAccessCsBetaAlerts(['ADMIN'])).toBe(true)
    expect(canAccessCsBetaAlerts(['MARKETPLACE_CS'])).toBe(false)
    expect(canAccessCsBetaAlerts(['EMPLOYEE', 'ADMIN'])).toBe(true)
    expect(isCsBetaAlertsPath('/cs-beta/alerts')).toBe(true)
    expect(isCsBetaAlertsPath('/m/cs-beta/alerts')).toBe(true)
    expect(isCsBetaAlertsPath('/api/cs-beta/alerts/unarchived-count')).toBe(true)
    expect(isCsBetaAlertsPath('/cs-beta')).toBe(false)
    expect(isCsBetaAlertsPath('/api/cs-beta/abc/escalate')).toBe(false)
  })

  it('requires a non-empty escalation note', () => {
    expect(parseEscalationNote('').ok).toBe(false)
    expect(parseEscalationNote('   ').ok).toBe(false)
    expect(parseEscalationNote(null).ok).toBe(false)
    expect(parseEscalationNote('Buyer is threatening a chargeback').ok).toBe(true)
  })
})
