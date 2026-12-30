import {
  canEditSheet,
  canManageSheet,
  canUseActiveSheets,
  canViewSheet,
  isActiveSheetsUnavailableError,
  sheetAccessForUser,
} from '@/lib/active-sheets'

const sheet = {
  ownerId: 'owner-1',
  shares: [
    { userId: 'editor-1', permission: 'EDIT' as const },
    { userId: 'viewer-1', permission: 'VIEW' as const },
  ],
}

describe('ActiveSheets access roles', () => {
  it('lets ADMIN and EMPLOYEE use ActiveSheets, including secondary roles', () => {
    expect(canUseActiveSheets({ role: 'ADMIN' })).toBe(true)
    expect(canUseActiveSheets({ role: 'EMPLOYEE' })).toBe(true)
    expect(canUseActiveSheets({ role: 'REVIEWER', secondaryRoles: ['EMPLOYEE'] })).toBe(true)
  })

  it('hides ActiveSheets from scoped portal roles', () => {
    expect(canUseActiveSheets({ role: 'CLIENT' })).toBe(false)
    expect(canUseActiveSheets({ role: 'VENDOR' })).toBe(false)
    expect(canUseActiveSheets({ role: 'REVIEWER' })).toBe(false)
    expect(canUseActiveSheets({ role: 'MARKETPLACE_CS' })).toBe(false)
  })
})

describe('ActiveSheets sheet permissions', () => {
  it('gives the owner full control', () => {
    expect(sheetAccessForUser('owner-1', sheet)).toBe('OWNER')
    expect(canViewSheet('owner-1', sheet)).toBe(true)
    expect(canEditSheet('owner-1', sheet)).toBe(true)
    expect(canManageSheet('owner-1', sheet)).toBe(true)
  })

  it('lets a shared editor view and edit, but not manage sharing or delete', () => {
    expect(sheetAccessForUser('editor-1', sheet)).toBe('EDIT')
    expect(canViewSheet('editor-1', sheet)).toBe(true)
    expect(canEditSheet('editor-1', sheet)).toBe(true)
    expect(canManageSheet('editor-1', sheet)).toBe(false)
  })

  it('lets a shared viewer open the sheet without editing', () => {
    expect(sheetAccessForUser('viewer-1', sheet)).toBe('VIEW')
    expect(canViewSheet('viewer-1', sheet)).toBe(true)
    expect(canEditSheet('viewer-1', sheet)).toBe(false)
    expect(canManageSheet('viewer-1', sheet)).toBe(false)
  })

  it('hides the sheet from everyone else', () => {
    expect(sheetAccessForUser('stranger', sheet)).toBeNull()
    expect(canViewSheet('stranger', sheet)).toBe(false)
    expect(canEditSheet('stranger', sheet)).toBe(false)
    expect(canManageSheet('stranger', sheet)).toBe(false)
  })
})

describe('ActiveSheets missing-table detection', () => {
  it('recognizes Prisma and Postgres missing-relation errors', () => {
    expect(isActiveSheetsUnavailableError({ code: 'P2021', message: 'The table `public.active_sheets` does not exist' })).toBe(true)
    expect(isActiveSheetsUnavailableError({ code: '42P01', message: 'relation "active_sheets" does not exist' })).toBe(true)
    expect(isActiveSheetsUnavailableError(new Error('relation "active_sheet_cells" does not exist'))).toBe(true)
  })

  it('does not treat unrelated failures as a missing ActiveSheets table', () => {
    expect(isActiveSheetsUnavailableError(new Error('connection refused'))).toBe(false)
    expect(isActiveSheetsUnavailableError({ code: 'P2002', message: 'Unique constraint failed' })).toBe(false)
  })
})
