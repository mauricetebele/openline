/**
 * Cookie-side CS Beta access check. Matches /cs-beta: Admins and Marketplace CS
 * agents, primary or secondary role. Reads the multi-role `__roles` cookie and
 * falls back to the single `__role` for sessions minted before multi-role.
 */
export function rolesFromCookieValues(rolesCookie?: string, roleCookie?: string): string[] {
  return (rolesCookie || roleCookie || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

export function canAccessCsBeta(roles: string[]): boolean {
  return roles.includes('ADMIN') || roles.includes('MARKETPLACE_CS')
}
