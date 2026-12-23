import { canAccessCsBeta, rolesFromCookieValues } from '../lib/cs-beta/access'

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
})
