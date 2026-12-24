import { Package, Mail, Boxes, Tag } from 'lucide-react'
import type { NavTopItem, NavGroup } from '@/lib/nav/navDefinition'
import { DEFAULT_NAV_ROWS, isNavGroup } from '@/lib/nav/navDefinition'
import {
  filterNavForUser, layoutFromRows, navLayoutSchema, resolveNavLayout, sameNavStructure, type NavLayout,
} from '@/lib/nav/navLayout'

const ids = (rows: NavTopItem[][]) =>
  rows.map(r => r.map(i => (isNavGroup(i) ? `${i.id}[${i.children.map(c => c.href).join(',')}]` : i.href)))

const DEF: NavTopItem[][] = [
  [
    { group: true, id: 'group:a', label: 'A', icon: Package, children: [
      { href: '/a1', label: 'A1', icon: Package },
      { href: '/a2', label: 'A2', icon: Package },
    ] },
    { href: '/mail', label: 'Mail', icon: Mail, requires: 'mail' },
  ],
  [
    { group: true, id: 'group:b', label: 'B', icon: Boxes, requires: 'notEmployee', children: [
      { href: '/b1', label: 'B1', icon: Boxes },
    ] },
    { href: '/x', label: 'X', icon: Tag },
  ],
]

describe('nav layout', () => {
  it('null layout renders the default structure unchanged', () => {
    expect(ids(resolveNavLayout(null, DEF))).toEqual(ids(DEF))
    expect(sameNavStructure(resolveNavLayout(null), DEFAULT_NAV_ROWS)).toBe(true)
  })

  it('round-trips the real default through save → resolve', () => {
    const layout = layoutFromRows(resolveNavLayout(null))
    expect(navLayoutSchema.safeParse(layout).success).toBe(true)
    expect(sameNavStructure(resolveNavLayout(layout), DEFAULT_NAV_ROWS)).toBe(true)
  })

  it('applies moves between rows and groups', () => {
    const layout: NavLayout = {
      version: 1,
      knownIds: ['group:a', '/a1', '/a2', '/mail', 'group:b', '/b1', '/x'],
      rows: [
        [{ type: 'link', id: '/x' }, { type: 'group', id: 'group:b', label: 'Bee', children: ['/b1', '/a2'] }],
        [{ type: 'group', id: 'group:a', label: 'A', children: ['/a1'] }, { type: 'link', id: '/mail' }],
      ],
    }
    const out = resolveNavLayout(layout, DEF)
    expect(ids(out)).toEqual([
      ['/x', 'group:b[/b1,/a2]'],
      ['group:a[/a1]', '/mail'],
    ])
    expect((out[0][1] as NavGroup).label).toBe('Bee')
  })

  it('appends items new in code in their default place and ignores removed ids', () => {
    const layout: NavLayout = {
      version: 1,
      knownIds: ['group:a', '/a1', '/mail', '/gone'],
      rows: [
        [{ type: 'link', id: '/mail' }, { type: 'link', id: '/gone' }, { type: 'group', id: 'group:a', label: 'A', children: ['/a1', '/gone'] }],
        [],
      ],
    }
    // /a2 (new, after /a1 in group:a), group:b (new group) + /b1, /x (new top-level after group:b)
    expect(ids(resolveNavLayout(layout, DEF))).toEqual([
      ['/mail', 'group:a[/a1,/a2]'],
      ['group:b[/b1]', '/x'],
    ])
  })

  it('keeps admin-deleted default groups deleted; their new links go top-level', () => {
    const layout: NavLayout = {
      version: 1,
      knownIds: ['group:a', '/a1', '/a2', '/mail', 'group:b', '/x'],
      rows: [[{ type: 'link', id: '/a1' }, { type: 'link', id: '/a2' }, { type: 'link', id: '/mail' }], [{ type: 'link', id: '/x' }]],
    }
    // group:b was deleted by admin; /b1 is new in code → end of its default row.
    expect(ids(resolveNavLayout(layout, DEF))).toEqual([
      ['/a1', '/a2', '/mail'],
      ['/x', '/b1'],
    ])
  })

  it('nests CS Beta inbox and admin alerts under the CS Beta group', () => {
    const cs = DEFAULT_NAV_ROWS.flat().find(i => isNavGroup(i) && i.id === 'group:cs-beta')
    expect(cs && isNavGroup(cs) ? cs.children.map(c => c.href) : []).toEqual(['/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts'])
    const adminNav = filterNavForUser(resolveNavLayout(null), { role: 'ADMIN' })
    const adminCs = adminNav.flat().find(i => isNavGroup(i) && i.id === 'group:cs-beta')
    expect(adminCs && isNavGroup(adminCs) ? adminCs.children.map(c => c.href) : []).toEqual(['/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts'])
    const employeeNav = filterNavForUser(resolveNavLayout(null), { role: 'EMPLOYEE' })
    expect(employeeNav.flat().some(i => isNavGroup(i) && i.id === 'group:cs-beta')).toBe(false)
  })

  it('pulls a previously top-level CS Beta link into the new CS Beta group', () => {
    const layout: NavLayout = {
      version: 1,
      knownIds: ['/cs-beta', '/customer-service'],
      rows: [
        [],
        [{ type: 'link', id: '/customer-service' }, { type: 'link', id: '/cs-beta' }],
      ],
    }
    const out = resolveNavLayout(layout)
    const cs = out.flat().find(i => isNavGroup(i) && i.id === 'group:cs-beta')
    expect(cs && isNavGroup(cs) ? cs.children.map(c => c.href) : []).toEqual(['/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts'])
    expect(out.flat().some(i => !isNavGroup(i) && i.href === '/cs-beta')).toBe(false)
  })

  it('access rules follow items when moved (children inherit default group rule)', () => {
    const layout: NavLayout = {
      version: 1,
      knownIds: ['group:a', '/a1', '/a2', '/mail', 'group:b', '/b1', '/x'],
      rows: [[{ type: 'link', id: '/b1' }, { type: 'group', id: 'group:a', label: 'A', children: ['/a1', '/a2', '/mail'] }], [{ type: 'link', id: '/x' }]],
    }
    const out = filterNavForUser(resolveNavLayout(layout, DEF), { role: 'EMPLOYEE', canAccessMail: false })
    expect(ids(out)).toEqual([['group:a[/a1,/a2]'], ['/x']])
  })
})
