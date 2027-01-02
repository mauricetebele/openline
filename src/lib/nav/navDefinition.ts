/**
 * Top navigation — default structure (data definition).
 *
 * This is the single source of truth for what the TopNav shows when nobody has
 * customised it in Settings → Top Nav Management. A saved layout (see
 * ./navLayout.ts) only *rearranges* these items; it can never add pages that
 * aren't defined here. New items added here later automatically show up in
 * their default place even for saved layouts.
 *
 * IDs must stay stable: links are keyed by `href`, groups and subgroups by
 * `id`. Renaming a group's `label` is safe; changing its `id` makes saved
 * layouts treat it as a brand-new group (and drop the old one).
 *
 * Nesting is one extra level: a top-level group may contain links and
 * subgroups; a subgroup may contain links only.
 *
 * Rearranging the default menu is a data edit in NAV_ITEMS below: move a
 * leaf, wrap links in a `{ subgroup: true, ... }` block, or change row
 * membership by reordering the array. Keep each page's href, label, icon,
 * and `requires` rule with the leaf so access travels with the page.
 */
import type { ElementType } from 'react'
import {
  ClipboardList,
  Truck, Tag, Tags, Package, Boxes, Building2, RotateCcw, ShoppingCart,
  LayoutGrid, RefreshCcw, PackageMinus, PackageOpen, Barcode, List, ListTodo,
  Store, Users, FileText, BarChart2, Cpu, Printer, Smartphone, BatteryCharging,
  Plus, PlusCircle, Search, ArrowRightLeft, Settings, History,
  Undo2, Upload, BookOpen, TrendingUp, Archive, CreditCard, FolderOpen, Brain, AlertCircle, Mail,
  Sparkles, Receipt, Ban, Wrench, KeyRound, MessageSquare, Hash, Activity, Bot, Bell, ShoppingBasket,
  Table2,
} from 'lucide-react'

/**
 * Visibility rule for an item (evaluated in TopNav against the signed-in user):
 *   oli         — user.canAccessOli
 *   mail        — user.canAccessMail or ADMIN
 *   admin       — ADMIN only
 *   notEmployee — hidden from EMPLOYEE role
 * Rules travel with the item, so moving it somewhere else keeps it restricted.
 * A link with no rule of its own inherits the rule of its *default* parent
 * (group or subgroup). Pages that used to inherit `notEmployee` from Reports
 * or `admin` from MAXIMUS keep those rules on the leaf itself.
 */
export type NavAccess = 'oli' | 'mail' | 'admin' | 'notEmployee'

export type NavLeaf = {
  href: string
  label: string
  icon: ElementType
  requires?: NavAccess
}
export type NavSubgroup = {
  subgroup: true
  id: string
  label: string
  icon: ElementType
  children: NavLeaf[]
  requires?: NavAccess
}
export type NavGroupChild = NavLeaf | NavSubgroup
export type NavGroup = {
  group: true
  id: string
  label: string
  icon: ElementType
  children: NavGroupChild[]
  requires?: NavAccess
}
export type NavTopItem = NavLeaf | NavGroup

export function isNavGroup(item: NavTopItem | NavGroupChild): item is NavGroup {
  return 'group' in item && (item as NavGroup).group === true
}

export function isNavSubgroup(item: NavTopItem | NavGroupChild): item is NavSubgroup {
  return 'subgroup' in item && (item as NavSubgroup).subgroup === true
}

export function isNavLeaf(item: NavTopItem | NavGroupChild): item is NavLeaf {
  return !isNavGroup(item) && !isNavSubgroup(item)
}

/** Stable id: href for links, `id` for groups and subgroups. */
export function navNodeId(item: NavTopItem | NavGroupChild): string {
  return isNavLeaf(item) ? item.href : item.id
}

/** Every page link under a top-level item, a group, or a subgroup. */
export function navLeavesOf(item: NavTopItem | NavGroupChild): NavLeaf[] {
  if (isNavGroup(item) || isNavSubgroup(item)) {
    return item.children.flatMap(child => (isNavSubgroup(child) ? child.children : [child]))
  }
  return [item]
}

/** Icon used for dropdown groups created in Settings (not defined in code). */
export const CUSTOM_GROUP_ICON: ElementType = FolderOpen

/**
 * Split the default top-level items across the two desktop rows.
 * Seven or fewer items stay on one row; otherwise split near the middle.
 */
function splitDefaultRows(items: NavTopItem[]): NavTopItem[][] {
  if (items.length <= 7) return [items, []]
  const row1Count = Math.ceil(items.length / 2)
  return [items.slice(0, row1Count), items.slice(row1Count)]
}

const NAV_ITEMS: NavTopItem[] = [
  { href: '/unshipped-orders', label: 'Order Fulfillment', icon: Package },
  {
    group: true,
    id: 'group:fulfillment',
    label: 'Shipping',
    icon: Package,
    children: [
      { href: '/fba-shipments',     label: 'FBA Shipments', icon: Truck },
      { href: '/shipping-manifest', label: 'Manifest',      icon: ClipboardList, requires: 'notEmployee' },
      {
        subgroup: true,
        id: 'group:fulfillment-shipping-tools',
        label: 'Shipping Tools',
        icon: Truck,
        children: [
          { href: '/create-shipping-labels', label: 'Create Shipping Labels', icon: Truck },
          { href: '/outbound-label',         label: 'Outbound Label',         icon: Printer },
          { href: '/return-label',           label: 'Return Label',           icon: Printer },
        ],
      },
      {
        subgroup: true,
        id: 'group:fulfillment-settings',
        label: 'Settings',
        icon: Settings,
        children: [
          { href: '/shipping-rules', label: 'BM Shipping Rules', icon: Settings },
        ],
      },
    ],
  },
  {
    group: true,
    id: 'group:inventory',
    label: 'Inventory',
    icon: LayoutGrid,
    children: [
      { href: '/inventory',           label: 'View Stock',         icon: LayoutGrid },
      { href: '/serial-search',       label: 'Serial Search',      icon: Barcode },
      { href: '/warehouse-supplies',  label: 'Warehouse Supplies', icon: Boxes },
      { href: '/device-diagnostics',  label: 'Diagnostics (QC)',   icon: Smartphone },
      {
        subgroup: true,
        id: 'group:inventory-tools',
        label: 'Inventory Tools',
        icon: Wrench,
        children: [
          { href: '/inventory/add',       label: 'Add Inventory',         icon: Plus },
          { href: '/inventory/sn-lookup', label: 'SN Lookup',             icon: Search },
          { href: '/inventory/move',      label: 'Move Inventory',        icon: ArrowRightLeft },
          { href: '/inventory/convert',   label: 'Convert SKU',           icon: Tag },
          { href: '/repair-orders',       label: 'Repair Orders',         icon: Wrench },
          { href: '/inventory/migrate',   label: 'Migration Tool',        icon: Upload },
          { href: '/po-line-items',       label: 'Backfill Cost Codes',   icon: ListTodo },
          { href: '/battery-health',      label: 'Battery Health Upload', icon: BatteryCharging },
          { href: '/bh-sort',             label: 'BH Sorting Tool',       icon: BatteryCharging },
          { href: '/unlock-codes',        label: 'Unlock Codes',          icon: KeyRound },
          { href: '/trg-ids',             label: 'TRG IDs',               icon: Hash },
        ],
      },
      {
        subgroup: true,
        id: 'group:inventory-legacy',
        label: 'Legacy',
        icon: Archive,
        children: [
          { href: '/legacy-po',       label: 'Legacy PO Data',  icon: Archive },
          { href: '/legacy-invoices', label: 'Legacy Invoices', icon: FileText },
          { href: '/legacy-rma',      label: 'Legacy RMA',      icon: Archive },
        ],
      },
    ],
  },
  {
    group: true,
    id: 'group:products',
    label: 'Products',
    icon: Boxes,
    children: [
      { href: '/products',            label: 'Products',            icon: Boxes },
      { href: '/product-families',    label: 'Product Families',    icon: Boxes },
      { href: '/description-guesser', label: 'Description Guessing', icon: Sparkles },
    ],
  },
  {
    group: true,
    id: 'group:marketplace',
    label: 'Marketplace',
    icon: Tags,
    children: [
      { href: '/marketplace-skus',       label: 'Marketplace SKUs',       icon: Tags },
      { href: '/create-listing',         label: 'Create Listing',         icon: PlusCircle },
      { href: '/bulk-listing',           label: 'Bulk Listing',           icon: List },
      { href: '/pricing-rules',          label: 'Pricing Rules',          icon: Tag },
      { href: '/repricing',              label: 'Repricing Feed',         icon: TrendingUp },
      { href: '/active-listing-pricing', label: 'Active Listing Pricing', icon: TrendingUp },
      {
        subgroup: true,
        id: 'group:marketplace-amazon',
        label: 'Amazon',
        icon: ShoppingCart,
        children: [
          { href: '/amazon-refunds',       label: 'Review Amazon Refunds', icon: RotateCcw, requires: 'notEmployee' },
          { href: '/chargeback-response',  label: 'Chargeback Response',   icon: FileText },
          { href: '/shipping-templates',   label: 'Shipping Templates',    icon: Truck },
          { href: '/removal-cases',        label: 'Removal Cases',         icon: AlertCircle },
          { href: '/asin-analyzer',        label: 'ASIN Analyzer',         icon: Search },
          { href: '/renewed-asin-lookup',  label: 'Renewed ASIN Lookup',   icon: Search },
          { href: '/renewed-asin-requests', label: 'Renewed ASIN Requests', icon: PlusCircle, requires: 'admin' },
        ],
      },
      {
        subgroup: true,
        id: 'group:marketplace-back-market',
        label: 'Back Market',
        icon: Store,
        children: [
          { href: '/bm-cases', label: 'BM Cases', icon: MessageSquare, requires: 'notEmployee' },
        ],
      },
    ],
  },
  {
    group: true,
    id: 'group:returns',
    label: 'Returns',
    icon: Undo2,
    children: [
      { href: '/process-returns',        label: 'Process Returns',       icon: PackageOpen },
      { href: '/marketplace-returns',    label: 'Marketplace Returns',   icon: Undo2 },
      { href: '/removal-shipments',      label: 'FBA Removals',          icon: PackageMinus },
      { href: '/wholesale/customer-rma', label: 'Wholesale RMA',         icon: RotateCcw },
      { href: '/vendor-rma',             label: 'Vendor Returns',        icon: PackageMinus },
      { href: '/returns/forecast',       label: 'MFN Returns Forecast',  icon: TrendingUp },
      { href: '/returns/needs-label',    label: 'MFN Needs Label',       icon: Tag },
    ],
  },
  {
    group: true,
    id: 'group:purchasing',
    label: 'Purchasing',
    icon: Building2,
    children: [
      { href: '/vendors',         label: 'Vendors',         icon: Building2 },
      { href: '/purchase-orders', label: 'Purchase Orders', icon: ShoppingCart },
      { href: '/vendor-ledger',   label: 'Vendor Ledger',   icon: BookOpen },
    ],
  },
  {
    group: true,
    id: 'group:wholesale',
    label: 'Wholesale',
    icon: Store,
    children: [
      { href: '/wholesale',                 label: 'Dashboard',     icon: Store },
      { href: '/wholesale/customers',       label: 'Customers',     icon: Users },
      { href: '/wholesale/orders',          label: 'Orders',        icon: FileText },
      { href: '/wholesale/payments',        label: 'Payments',      icon: CreditCard },
      { href: '/wholesale/aging',           label: 'Aging Summary', icon: BarChart2 },
      { href: '/wholesale/customers?new=1', label: 'Add a Customer', icon: Plus },
    ],
  },
  {
    group: true,
    id: 'group:reports',
    label: 'Reports',
    icon: BarChart2,
    children: [
      {
        subgroup: true,
        id: 'group:reports-performance',
        label: 'Performance',
        icon: TrendingUp,
        children: [
          { href: '/profitability', label: 'Profitability', icon: TrendingUp, requires: 'notEmployee' },
          { href: '/sales-stats',   label: 'Sales Stats',   icon: BarChart2, requires: 'notEmployee' },
          { href: '/return-rates',  label: 'Return Rates',  icon: RotateCcw, requires: 'notEmployee' },
        ],
      },
      {
        subgroup: true,
        id: 'group:reports-sales',
        label: 'Sales',
        icon: Users,
        children: [
          { href: '/customers',        label: 'View Customers',   icon: Users },
          { href: '/repeat-customers', label: 'Repeat Customers', icon: Users, requires: 'notEmployee' },
        ],
      },
      {
        subgroup: true,
        id: 'group:reports-amazon',
        label: 'Amazon',
        icon: ShoppingCart,
        children: [
          { href: '/fba-sales-report',            label: 'FBA Sales',              icon: BarChart2, requires: 'notEmployee' },
          { href: '/transactions',                label: 'Transactions',           icon: CreditCard, requires: 'notEmployee' },
          { href: '/fba-refunds',                 label: 'FBA Refunds',            icon: RefreshCcw },
          { href: '/returns',                     label: 'MFN Returns',            icon: RotateCcw },
          { href: '/lost-inbound-reimbursements', label: 'Lost Inbound Reimb.',    icon: AlertCircle },
          { href: '/incoming-return-labels',      label: 'Incoming Return Labels', icon: Truck },
          { href: '/free-replacements',           label: 'Free Replacements',      icon: RefreshCcw },
        ],
      },
      {
        subgroup: true,
        id: 'group:reports-back-market',
        label: 'Back Market',
        icon: Store,
        children: [
          { href: '/backmarket-financials', label: 'BM Financials',    icon: BookOpen, requires: 'notEmployee' },
          { href: '/bm-unpaid-orders',      label: 'BM Unpaid Orders', icon: AlertCircle, requires: 'notEmployee' },
        ],
      },
      {
        subgroup: true,
        id: 'group:reports-recovery',
        label: 'Recovery',
        icon: Receipt,
        children: [
          { href: '/fedex-bill-audit', label: 'Fedex Bill Auditing', icon: Receipt, requires: 'notEmployee' },
          { href: '/orphan-labels',    label: 'Orphaned Labels',     icon: Ban, requires: 'notEmployee' },
        ],
      },
      {
        subgroup: true,
        id: 'group:reports-internal',
        label: 'Internal',
        icon: History,
        children: [
          { href: '/inventory/events',    label: 'Transaction History',  icon: History },
          { href: '/label-print-history', label: 'Label Print History',  icon: Printer, requires: 'notEmployee' },
          { href: '/audit',               label: 'Change Log',           icon: ClipboardList },
          { href: '/activity',            label: 'User Activity',        icon: Activity, requires: 'admin' },
        ],
      },
    ],
  },
  {
    group: true,
    id: 'group:special-tools',
    label: 'Special Tools',
    icon: Cpu,
    children: [
      { href: '/active-sheets', label: 'ActiveSheets', icon: Table2 },
      { href: '/sickw',         label: 'SICKW',        icon: Smartphone },
      { href: '/nori',          label: 'Nori',         icon: Bot },
      { href: '/gws-bot',       label: 'GWS Bot',      icon: ShoppingBasket },
      {
        subgroup: true,
        id: 'group:special-tools-system',
        label: 'System Maintenance',
        icon: Settings,
        children: [
          { href: '/cron-status', label: 'Cron Status', icon: Activity },
        ],
      },
    ],
  },
  { href: '/mail',  label: 'Mail',              icon: Mail, requires: 'mail' },
  { href: '/oli',   label: 'OLI',               icon: Brain, requires: 'oli' },
  { href: '/cases', label: 'Resolution Center', icon: FolderOpen },
  {
    group: true,
    id: 'group:cs-beta',
    label: 'MAXIMUS',
    icon: Sparkles,
    requires: 'admin',
    children: [
      { href: '/cs-beta',          label: 'Inbox',    icon: Sparkles, requires: 'admin' },
      { href: '/cs-beta/holdover', label: 'Holdover', icon: Settings, requires: 'admin' },
      { href: '/cs-beta/alerts',   label: 'Alerts',   icon: Bell, requires: 'admin' },
    ],
  },
]

/**
 * Default nav, split into the two desktop rows. Mobile renders the rows
 * concatenated in order.
 */
export const DEFAULT_NAV_ROWS: NavTopItem[][] = splitDefaultRows(NAV_ITEMS)

export const NAV_ROW_COUNT = DEFAULT_NAV_ROWS.length
