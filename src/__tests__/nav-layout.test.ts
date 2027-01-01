import { Package, Mail, Boxes, Tag } from 'lucide-react'
import type { NavTopItem, NavGroup, NavSubgroup } from '@/lib/nav/navDefinition'
import {
  DEFAULT_NAV_ROWS, isNavGroup, isNavSubgroup, navLeavesOf,
} from '@/lib/nav/navDefinition'
import {
  filterNavForUser, layoutFromRows, navLayoutSchema, parseNavLayout, resolveNavLayout,
  sameNavStructure, type AnyNavLayout, type NavLayout,
} from '@/lib/nav/navLayout'

const hrefsOf = (rows: NavTopItem[][]) =>
  rows.flatMap(r => r.flatMap(i => navLeavesOf(i).map(c => c.href)))

const ids = (rows: NavTopItem[][]) =>
  rows.map(r => r.map(i => {
    if (!isNavGroup(i)) return i.href
    const kids = i.children.map(c => (
      isNavSubgroup(c) ? `${c.id}[${c.children.map(l => l.href).join(',')}]` : c.href
    ))
    return `${i.id}[${kids.join(',')}]`
  }))

const findGroup = (rows: NavTopItem[][], id: string): NavGroup | undefined => {
  for (const row of rows) for (const item of row) if (isNavGroup(item) && item.id === id) return item
  return undefined
}

const findSubgroup = (rows: NavTopItem[][], id: string): NavSubgroup | undefined => {
  for (const row of rows) {
    for (const item of row) {
      if (!isNavGroup(item)) continue
      for (const child of item.children) if (isNavSubgroup(child) && child.id === id) return child
    }
  }
  return undefined
}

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

const EXPECTED_HREFS = [
  '/unshipped-orders', '/create-shipping-labels', '/outbound-label', '/shipping-templates',
  '/shipping-manifest', '/label-print-history', '/orphan-labels', '/fedex-bill-audit',
  '/fba-shipments', '/removal-shipments', '/removal-cases', '/lost-inbound-reimbursements',
  '/fba-sales-report', '/fba-refunds',
  '/create-listing', '/bulk-listing', '/asin-analyzer', '/renewed-asin-lookup', '/renewed-asin-requests',
  '/amazon-refunds', '/chargeback-response', '/returns', '/returns/forecast',
  '/backmarket-financials', '/bm-unpaid-orders', '/bm-cases', '/shipping-rules',
  '/inventory', '/inventory/add', '/inventory/move', '/inventory/convert', '/inventory/sn-lookup',
  '/serial-search', '/inventory/events', '/repair-orders', '/warehouse-supplies', '/active-sheets',
  '/inventory/migrate',
  '/products', '/product-families', '/marketplace-skus', '/repricing', '/active-listing-pricing',
  '/pricing-rules', '/description-guesser', '/po-line-items',
  '/process-returns', '/incoming-return-labels', '/return-label', '/marketplace-returns',
  '/wholesale/customer-rma', '/vendor-rma', '/free-replacements', '/legacy-rma',
  '/device-diagnostics', '/sickw', '/battery-health', '/bh-sort', '/unlock-codes', '/trg-ids',
  '/wholesale', '/wholesale/orders', '/wholesale/payments', '/wholesale/aging',
  '/customers', '/wholesale/customers?new=1', '/wholesale/customers', '/repeat-customers',
  '/vendors', '/purchase-orders', '/vendor-ledger', '/legacy-po', '/legacy-invoices',
  '/mail', '/cases', '/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts', '/oli',
  '/profitability', '/sales-stats', '/return-rates', '/transactions',
  '/nori', '/gws-bot', '/cron-status', '/audit', '/activity',
]

const OLD_V1_LAYOUT: AnyNavLayout = {
  version: 1,
  knownIds: [
    'group:fulfillment', '/unshipped-orders', '/shipping-rules', '/fba-shipments',
    '/lost-inbound-reimbursements', '/removal-shipments', '/removal-cases',
    '/mail',
    'group:inventory', '/inventory', '/inventory/add', '/inventory/sn-lookup', '/inventory/move',
    '/inventory/convert', '/repair-orders', '/inventory/events', '/inventory/migrate',
    '/warehouse-supplies', '/active-sheets', '/legacy-po', '/legacy-invoices',
    'group:products', '/products', '/product-families', '/repricing', '/active-listing-pricing',
    '/asin-analyzer', '/description-guesser', '/po-line-items',
    '/marketplace-skus',
    'group:returns', '/returns/forecast', '/process-returns', '/incoming-return-labels',
    '/marketplace-returns', '/wholesale/customer-rma', '/vendor-rma', '/legacy-rma', '/free-replacements',
    'group:vendors', '/vendors', '/purchase-orders', '/vendor-ledger',
    'group:reports', '/profitability', '/backmarket-financials', '/bm-unpaid-orders', '/bm-cases',
    '/sales-stats', '/return-rates', '/fba-sales-report', '/shipping-manifest', '/transactions',
    '/amazon-refunds', '/repeat-customers', '/fedex-bill-audit', '/orphan-labels',
    '/label-print-history', '/activity',
    'group:customers', '/customers', '/wholesale/customers?new=1',
    '/oli', '/cases',
    'group:cs-beta', '/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts',
    '/serial-search', '/device-diagnostics',
    'group:special-tools', '/fba-refunds', '/chargeback-response', '/returns', '/shipping-templates',
    '/return-label', '/outbound-label', '/create-shipping-labels', '/create-listing', '/bulk-listing',
    '/pricing-rules', '/sickw', '/battery-health', '/bh-sort', '/unlock-codes', '/trg-ids',
    '/audit', '/cron-status', '/nori', '/gws-bot', '/renewed-asin-lookup',
    'group:wholesale', '/wholesale', '/wholesale/customers', '/wholesale/orders',
    '/wholesale/payments', '/wholesale/aging',
  ],
  rows: [
    [
      { type: 'group', id: 'group:fulfillment', label: 'Fulfillment', children: [
        '/unshipped-orders', '/shipping-rules', '/fba-shipments', '/lost-inbound-reimbursements',
        '/removal-shipments', '/removal-cases',
      ] },
      { type: 'link', id: '/mail' },
      { type: 'group', id: 'group:inventory', label: 'Inventory', children: [
        '/inventory', '/inventory/add', '/inventory/sn-lookup', '/inventory/move', '/inventory/convert',
        '/repair-orders', '/inventory/events', '/inventory/migrate', '/warehouse-supplies',
        '/active-sheets', '/legacy-po', '/legacy-invoices',
      ] },
      { type: 'group', id: 'group:products', label: 'Products', children: [
        '/products', '/product-families', '/repricing', '/active-listing-pricing', '/asin-analyzer',
        '/description-guesser', '/po-line-items',
      ] },
      { type: 'link', id: '/marketplace-skus' },
      { type: 'group', id: 'group:returns', label: 'Returns', children: [
        '/returns/forecast', '/process-returns', '/incoming-return-labels', '/marketplace-returns',
        '/wholesale/customer-rma', '/vendor-rma', '/legacy-rma', '/free-replacements',
      ] },
      { type: 'group', id: 'group:vendors', label: 'Vendors', children: [
        '/vendors', '/purchase-orders', '/vendor-ledger',
      ] },
    ],
    [
      { type: 'group', id: 'group:reports', label: 'Reports', children: [
        '/profitability', '/backmarket-financials', '/bm-unpaid-orders', '/bm-cases', '/sales-stats',
        '/return-rates', '/fba-sales-report', '/shipping-manifest', '/transactions', '/amazon-refunds',
        '/repeat-customers', '/fedex-bill-audit', '/orphan-labels', '/label-print-history', '/activity',
      ] },
      { type: 'group', id: 'group:customers', label: 'Customers', children: [
        '/customers', '/wholesale/customers?new=1',
      ] },
      { type: 'link', id: '/oli' },
      { type: 'link', id: '/cases' },
      { type: 'group', id: 'group:cs-beta', label: 'MAXIMUS', children: [
        '/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts',
      ] },
      { type: 'link', id: '/serial-search' },
      { type: 'link', id: '/device-diagnostics' },
      { type: 'group', id: 'group:special-tools', label: 'Special Tools', children: [
        '/fba-refunds', '/chargeback-response', '/returns', '/shipping-templates', '/return-label',
        '/outbound-label', '/create-shipping-labels', '/create-listing', '/bulk-listing',
        '/pricing-rules', '/sickw', '/battery-health', '/bh-sort', '/unlock-codes', '/trg-ids',
        '/audit', '/cron-status', '/nori', '/gws-bot', '/renewed-asin-lookup',
      ] },
      { type: 'group', id: 'group:wholesale', label: 'Wholesale', children: [
        '/wholesale', '/wholesale/customers', '/wholesale/orders', '/wholesale/payments', '/wholesale/aging',
      ] },
    ],
  ],
}

describe('nav layout', () => {
  it('null layout renders the default structure unchanged', () => {
    expect(ids(resolveNavLayout(null, DEF))).toEqual(ids(DEF))
    expect(sameNavStructure(resolveNavLayout(null), DEFAULT_NAV_ROWS)).toBe(true)
  })

  it('default nav lists every page exactly once in the approved order', () => {
    const hrefs = hrefsOf(DEFAULT_NAV_ROWS)
    expect(hrefs.sort()).toEqual([...EXPECTED_HREFS].sort())
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(DEFAULT_NAV_ROWS.flat().map(i => (isNavGroup(i) ? i.label : i.label))).toEqual([
      'Order Fulfillment', 'Shipping', 'Inventory', 'Products', 'Marketplace', 'Returns',
      'Purchasing', 'Wholesale', 'Reports', 'Special Tools', 'Mail', 'OLI', 'Resolution Center', 'MAXIMUS',
    ])
    expect(DEFAULT_NAV_ROWS.flat()[0]).toMatchObject({ href: '/unshipped-orders', label: 'Order Fulfillment' })
    const returns = findGroup(resolveNavLayout(null), 'group:returns')
    expect(returns?.children.map(c => (isNavSubgroup(c) ? c.id : c.href))).toEqual([
      '/process-returns', '/marketplace-returns', '/removal-shipments',
      '/wholesale/customer-rma', '/vendor-rma', '/returns/forecast',
    ])
    const changeLog = navLeavesOf(findGroup(resolveNavLayout(null), 'group:reports')!).find(l => l.href === '/audit')
    expect(changeLog?.label).toBe('Change Log')
  })

  it('resolves nested subgroups from the default definition', () => {
    const resolved = resolveNavLayout(null)
    const subgroups = resolved.flat().flatMap(item => (
      isNavGroup(item) ? item.children.filter(isNavSubgroup) : []
    ))
    expect(subgroups.length).toBeGreaterThan(0)
    for (const sub of subgroups) {
      expect(sub.children.length).toBeGreaterThan(0)
      expect(sub.children.every(child => typeof child.href === 'string')).toBe(true)
    }
  })

  it('round-trips the real default through save → resolve', () => {
    const layout = layoutFromRows(resolveNavLayout(null))
    expect(layout.version).toBe(2)
    expect(navLayoutSchema.safeParse(layout).success).toBe(true)
    expect(sameNavStructure(resolveNavLayout(layout), DEFAULT_NAV_ROWS)).toBe(true)
  })

  it('applies moves between rows and groups', () => {
    const layout: NavLayout = {
      version: 2,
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

  it('round-trips nested subgroups in a v2 layout', () => {
    const nested: NavTopItem[][] = [[
      { group: true, id: 'group:a', label: 'A', icon: Package, children: [
        { href: '/a1', label: 'A1', icon: Package },
        { subgroup: true, id: 'custom:sub1', label: 'Sub', icon: Package, children: [
          { href: '/a2', label: 'A2', icon: Package },
        ] },
      ] },
    ], []]
    const layout = layoutFromRows(nested, DEF)
    expect(navLayoutSchema.safeParse(layout).success).toBe(true)
    const out = resolveNavLayout(layout, DEF)
    const group = findGroup(out, 'group:a')
    expect(group?.children.some(c => isNavSubgroup(c) && c.id === 'custom:sub1')).toBe(true)
    expect(findSubgroup(out, 'custom:sub1')?.children.map(c => c.href)).toEqual(['/a2'])
  })

  it('appends items new in code in their default place and ignores removed ids', () => {
    const layout: NavLayout = {
      version: 2,
      knownIds: ['group:a', '/a1', '/mail', '/gone'],
      rows: [
        [{ type: 'link', id: '/mail' }, { type: 'link', id: '/gone' }, { type: 'group', id: 'group:a', label: 'A', children: ['/a1', '/gone'] }],
        [],
      ],
    }
    expect(ids(resolveNavLayout(layout, DEF))).toEqual([
      ['/mail', 'group:a[/a1,/a2]'],
      ['group:b[/b1]', '/x'],
    ])
  })

  it('keeps admin-deleted default groups deleted; their new links go top-level', () => {
    const layout: NavLayout = {
      version: 2,
      knownIds: ['group:a', '/a1', '/a2', '/mail', 'group:b', '/x'],
      rows: [[{ type: 'link', id: '/a1' }, { type: 'link', id: '/a2' }, { type: 'link', id: '/mail' }], [{ type: 'link', id: '/x' }]],
    }
    expect(ids(resolveNavLayout(layout, DEF))).toEqual([
      ['/a1', '/a2', '/mail'],
      ['/x', '/b1'],
    ])
  })

  it('parses a v1 saved layout and does not crash', () => {
    expect(parseNavLayout(OLD_V1_LAYOUT)).not.toBeNull()
    expect(() => resolveNavLayout(OLD_V1_LAYOUT)).not.toThrow()
  })

  it('migrates a v1 saved layout onto the nested default without dropping pages', () => {
    const out = resolveNavLayout(OLD_V1_LAYOUT)
    const hrefs = hrefsOf(out)
    expect(hrefs.sort()).toEqual([...EXPECTED_HREFS].sort())
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(findGroup(out, 'group:customers')).toBeUndefined()
    expect(findGroup(out, 'group:vendors')).toBeUndefined()
    expect(findGroup(out, 'group:fulfillment')?.label).toBe('Shipping')
    expect(hrefs).toEqual(expect.arrayContaining(['/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts', '/removal-shipments']))
  })

  it('keeps custom dropdowns from a v1 layout', () => {
    const layout: AnyNavLayout = {
      version: 1,
      knownIds: OLD_V1_LAYOUT.knownIds,
      rows: [
        [{ type: 'group', id: 'custom:mine', label: 'Mine', children: ['/unshipped-orders', '/mail'] }],
        [],
      ],
    }
    const out = resolveNavLayout(layout)
    const custom = findGroup(out, 'custom:mine')
    expect(custom?.children.map(c => (isNavSubgroup(c) ? c.id : c.href))).toEqual(['/unshipped-orders', '/mail'])
    expect(hrefsOf(out).filter(h => h === '/unshipped-orders')).toHaveLength(1)
    expect(hrefsOf(out).sort()).toEqual([...EXPECTED_HREFS].sort())
  })

  it('keeps MAXIMUS pages admin-only wherever they sit in the default nav', () => {
    const hrefs = hrefsOf(resolveNavLayout(null))
    expect(hrefs).toEqual(expect.arrayContaining(['/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts']))
    const adminHrefs = hrefsOf(filterNavForUser(resolveNavLayout(null), { role: 'ADMIN' }))
    expect(adminHrefs).toEqual(expect.arrayContaining(['/cs-beta', '/cs-beta/holdover', '/cs-beta/alerts']))
    const employeeHrefs = hrefsOf(filterNavForUser(resolveNavLayout(null), { role: 'EMPLOYEE' }))
    expect(employeeHrefs).not.toContain('/cs-beta')
    expect(employeeHrefs).not.toContain('/cs-beta/holdover')
    expect(employeeHrefs).not.toContain('/cs-beta/alerts')
  })

  it('pulls a previously top-level nested link into its default subgroup', () => {
    const nestedDef: NavTopItem[][] = [[
      { group: true, id: 'group:parent', label: 'Parent', icon: Package, children: [
        { subgroup: true, id: 'group:child', label: 'Child', icon: Package, children: [
          { href: '/nested', label: 'Nested', icon: Package },
          { href: '/nested/alerts', label: 'Alerts', icon: Package },
        ] },
      ] },
    ], []]
    const layout: NavLayout = {
      version: 2,
      knownIds: ['/nested', '/other'],
      rows: [
        [{ type: 'link', id: '/nested' }],
        [],
      ],
    }
    const out = resolveNavLayout(layout, nestedDef)
    expect(findSubgroup(out, 'group:child')?.children.map(c => c.href)).toEqual(['/nested', '/nested/alerts'])
    expect(out.flat().some(i => !isNavGroup(i) && i.href === '/nested')).toBe(false)
  })

  it('access rules follow items when moved (children inherit default group rule)', () => {
    const layout: NavLayout = {
      version: 2,
      knownIds: ['group:a', '/a1', '/a2', '/mail', 'group:b', '/b1', '/x'],
      rows: [[{ type: 'link', id: '/b1' }, { type: 'group', id: 'group:a', label: 'A', children: ['/a1', '/a2', '/mail'] }], [{ type: 'link', id: '/x' }]],
    }
    const out = filterNavForUser(resolveNavLayout(layout, DEF), { role: 'EMPLOYEE', canAccessMail: false })
    expect(ids(out)).toEqual([['group:a[/a1,/a2]'], ['/x']])
  })
})

describe('nav access rules', () => {
  const resolved = resolveNavLayout(null)

  function visibleHrefs(user: Parameters<typeof filterNavForUser>[1]) {
    return hrefsOf(filterNavForUser(resolved, user))
  }

  it('hides notEmployee pages from employees, including pages that left Reports', () => {
    const hrefs = visibleHrefs({ role: 'EMPLOYEE' })
    for (const href of [
      '/profitability', '/sales-stats', '/return-rates', '/transactions',
      '/backmarket-financials', '/bm-unpaid-orders', '/bm-cases',
      '/fba-sales-report', '/amazon-refunds', '/repeat-customers',
      '/shipping-manifest', '/fedex-bill-audit', '/orphan-labels', '/label-print-history',
    ]) {
      expect(hrefs).not.toContain(href)
    }
    expect(hrefs).toContain('/unshipped-orders')
    expect(hrefs).toContain('/shipping-rules')
    expect(hrefs).toContain('/nori')
    expect(hrefs).toContain('/audit')
    for (const href of [
      '/fba-refunds', '/returns', '/lost-inbound-reimbursements',
      '/incoming-return-labels', '/free-replacements', '/inventory/events',
    ]) {
      expect(hrefs).toContain(href)
    }
  })

  it('shows notEmployee pages to managers and admins', () => {
    expect(visibleHrefs({ role: 'MANAGER' })).toContain('/profitability')
    expect(visibleHrefs({ role: 'ADMIN' })).toContain('/amazon-refunds')
  })

  it('keeps mail, oli, and admin rules on the moved pages', () => {
    expect(visibleHrefs({ role: 'EMPLOYEE', canAccessMail: false, canAccessOli: false })).not.toContain('/mail')
    expect(visibleHrefs({ role: 'EMPLOYEE', canAccessMail: true })).toContain('/mail')
    expect(visibleHrefs({ role: 'ADMIN' })).toContain('/mail')
    expect(visibleHrefs({ role: 'MANAGER', canAccessOli: false })).not.toContain('/oli')
    expect(visibleHrefs({ role: 'MANAGER', canAccessOli: true })).toContain('/oli')
    expect(visibleHrefs({ role: 'MANAGER' })).not.toContain('/activity')
    expect(visibleHrefs({ role: 'ADMIN' })).toContain('/activity')
    expect(visibleHrefs({ role: 'MANAGER' })).not.toContain('/cs-beta')
    expect(visibleHrefs({ role: 'ADMIN' })).toContain('/cs-beta/holdover')
    expect(visibleHrefs({ role: 'MANAGER' })).not.toContain('/renewed-asin-requests')
    expect(visibleHrefs({ role: 'EMPLOYEE' })).not.toContain('/renewed-asin-requests')
    expect(visibleHrefs({ role: 'ADMIN' })).toContain('/renewed-asin-requests')
  })

  it('hides empty menus and submenus after filtering', () => {
    const employee = filterNavForUser(resolved, { role: 'EMPLOYEE', canAccessMail: false, canAccessOli: false })
    for (const item of employee.flat()) {
      if (!isNavGroup(item)) continue
      expect(item.children.length).toBeGreaterThan(0)
      for (const child of item.children) {
        if (isNavSubgroup(child)) expect(child.children.length).toBeGreaterThan(0)
      }
    }
    expect(hrefsOf(employee)).toContain('/cases')
    expect(hrefsOf(employee)).not.toContain('/mail')
    expect(hrefsOf(employee)).not.toContain('/oli')

    const nestedHidden = filterNavForUser([[
      { group: true, id: 'group:parent', label: 'Parent', icon: Mail, children: [
        { subgroup: true, id: 'group:secret', label: 'Secret', icon: Mail, requires: 'admin', children: [
          { href: '/secret', label: 'Secret', icon: Mail, requires: 'admin' },
        ] },
        { href: '/open', label: 'Open', icon: Mail },
      ] },
    ]], { role: 'EMPLOYEE' })
    expect(findSubgroup(nestedHidden, 'group:secret')).toBeUndefined()
    expect(findGroup(nestedHidden, 'group:parent')?.children.map(c => (isNavSubgroup(c) ? c.id : c.href))).toEqual(['/open'])

    const noMailSupport = filterNavForUser([
      [{ group: true, id: 'group:mail-only', label: 'Mail only', icon: Mail, children: [
        { href: '/mail', label: 'Mail', icon: Mail, requires: 'mail' },
      ] }],
    ], { role: 'EMPLOYEE', canAccessMail: false })
    expect(noMailSupport.flat()).toHaveLength(0)
  })
})
