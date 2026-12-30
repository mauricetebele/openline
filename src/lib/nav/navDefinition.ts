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
  // ── Row 1 ────────────────────────────────────────────────────────────────
  {
    group: true,
    id: 'group:orders-shipping',
    label: 'Orders & Shipping',
    icon: Truck,
    children: [
      { href: '/unshipped-orders',         label: 'Order Fulfillment',      icon: Package },
      { href: '/create-shipping-labels',   label: 'Create Shipping Labels', icon: Truck },
      { href: '/outbound-label',           label: 'Outbound Label',         icon: Printer },
      { href: '/shipping-templates',       label: 'Shipping Templates',     icon: Truck },
      { href: '/shipping-manifest',        label: 'Manifest',               icon: ClipboardList, requires: 'notEmployee' },
      { href: '/label-print-history',      label: 'Label Print History',    icon: Printer, requires: 'notEmployee' },
      { href: '/orphan-labels',            label: 'Orphaned Labels',        icon: Ban, requires: 'notEmployee' },
      { href: '/fedex-bill-audit',         label: 'Fedex Bill Auditing',    icon: Receipt, requires: 'notEmployee' },
    ],
  },
  {
    group: true,
    id: 'group:amazon',
    label: 'Amazon',
    icon: ShoppingCart,
    children: [
      {
        subgroup: true,
        id: 'group:amazon-fba',
        label: 'FBA',
        icon: Truck,
        children: [
          { href: '/fba-shipments',                 label: 'FBA Shipments',       icon: Truck },
          { href: '/removal-shipments',             label: 'FBA Removals',        icon: PackageMinus },
          { href: '/removal-cases',                 label: 'Removal Cases',       icon: AlertCircle },
          { href: '/lost-inbound-reimbursements',   label: 'Lost Inbound Reimb.', icon: AlertCircle },
          { href: '/fba-sales-report',              label: 'FBA Sales',           icon: BarChart2, requires: 'notEmployee' },
          { href: '/fba-refunds',                   label: 'FBA Refunds',         icon: RefreshCcw },
        ],
      },
      {
        subgroup: true,
        id: 'group:amazon-listings',
        label: 'Listings',
        icon: List,
        children: [
          { href: '/create-listing',        label: 'Create Listing',      icon: PlusCircle },
          { href: '/bulk-listing',          label: 'Bulk Listing',        icon: List },
          { href: '/asin-analyzer',         label: 'ASIN Analyzer',       icon: Search },
          { href: '/renewed-asin-lookup',   label: 'Renewed ASIN Lookup', icon: Search },
        ],
      },
      {
        subgroup: true,
        id: 'group:amazon-refunds',
        label: 'Refunds & Chargebacks',
        icon: RotateCcw,
        children: [
          { href: '/amazon-refunds',        label: 'Review Amazon Refunds', icon: RotateCcw, requires: 'notEmployee' },
          { href: '/chargeback-response',   label: 'Chargeback Response',   icon: FileText },
          { href: '/returns',               label: 'MFN Returns',           icon: RotateCcw },
          { href: '/returns/forecast',      label: 'MFN Returns Forecast',  icon: TrendingUp },
        ],
      },
    ],
  },
  {
    group: true,
    id: 'group:back-market',
    label: 'Back Market',
    icon: Store,
    children: [
      { href: '/backmarket-financials', label: 'BM Financials',     icon: BookOpen, requires: 'notEmployee' },
      { href: '/bm-unpaid-orders',      label: 'BM Unpaid Orders',  icon: AlertCircle, requires: 'notEmployee' },
      { href: '/bm-cases',              label: 'BM Cases',          icon: MessageSquare, requires: 'notEmployee' },
      { href: '/shipping-rules',        label: 'BM Shipping Rules', icon: Settings },
    ],
  },
  {
    group: true,
    id: 'group:inventory',
    label: 'Inventory',
    icon: LayoutGrid,
    children: [
      { href: '/inventory',            label: 'View Stock',          icon: LayoutGrid },
      { href: '/inventory/add',        label: 'Add Inventory',       icon: Plus },
      { href: '/inventory/move',       label: 'Move Inventory',      icon: ArrowRightLeft },
      { href: '/inventory/convert',    label: 'Convert SKU',         icon: Tag },
      { href: '/inventory/sn-lookup',  label: 'SN Lookup',           icon: Search },
      { href: '/serial-search',        label: 'Serial Search',       icon: Barcode },
      { href: '/inventory/events',     label: 'Transaction History', icon: History },
      { href: '/repair-orders',        label: 'Repair Orders',       icon: Wrench },
      { href: '/warehouse-supplies',   label: 'Warehouse Supplies',  icon: Boxes },
      { href: '/active-sheets',        label: 'ActiveSheets',        icon: Table2 },
      { href: '/inventory/migrate',    label: 'Migration Tool',      icon: Upload },
    ],
  },
  {
    group: true,
    id: 'group:products',
    label: 'Products & Pricing',
    icon: Boxes,
    children: [
      { href: '/products',                label: 'Products',               icon: Boxes },
      { href: '/product-families',        label: 'Product Families',       icon: Boxes },
      { href: '/marketplace-skus',        label: 'Marketplace SKUs',       icon: Tags },
      { href: '/repricing',               label: 'Repricing Feed',         icon: TrendingUp },
      { href: '/active-listing-pricing',  label: 'Active Listing Pricing', icon: TrendingUp },
      { href: '/pricing-rules',           label: 'Pricing Rules',          icon: Tag },
      { href: '/description-guesser',     label: 'Description Guessing',   icon: Sparkles },
      { href: '/po-line-items',           label: 'Backfill Cost Codes',    icon: ListTodo },
    ],
  },
  // ── Row 2 ────────────────────────────────────────────────────────────────
  {
    group: true,
    id: 'group:returns',
    label: 'Returns',
    icon: Undo2,
    children: [
      { href: '/process-returns',         label: 'Process Returns',        icon: PackageOpen },
      { href: '/incoming-return-labels',  label: 'Incoming Return Labels', icon: Truck },
      { href: '/return-label',            label: 'Return Label',           icon: Printer },
      { href: '/marketplace-returns',     label: 'Marketplace Returns',    icon: Undo2 },
      { href: '/wholesale/customer-rma',  label: 'Wholesale RMA',          icon: RotateCcw },
      { href: '/vendor-rma',              label: 'Vendor Returns',         icon: PackageMinus },
      { href: '/free-replacements',       label: 'Free Replacements',      icon: RefreshCcw },
      { href: '/legacy-rma',              label: 'Legacy RMA',             icon: Archive },
    ],
  },
  {
    group: true,
    id: 'group:device-tools',
    label: 'Device Tools',
    icon: Cpu,
    children: [
      { href: '/device-diagnostics', label: 'Diagnostics',           icon: Smartphone },
      { href: '/sickw',              label: 'SICKW',                 icon: Smartphone },
      { href: '/battery-health',     label: 'Battery Health Upload', icon: BatteryCharging },
      { href: '/bh-sort',            label: 'BH Sorting Tool',       icon: BatteryCharging },
      { href: '/unlock-codes',       label: 'Unlock Codes',          icon: KeyRound },
      { href: '/trg-ids',            label: 'TRG IDs',               icon: Hash },
    ],
  },
  {
    group: true,
    id: 'group:sales-buying',
    label: 'Sales & Buying',
    icon: ShoppingCart,
    children: [
      {
        subgroup: true,
        id: 'group:wholesale',
        label: 'Wholesale',
        icon: Store,
        children: [
          { href: '/wholesale',                 label: 'Dashboard',            icon: Store },
          { href: '/wholesale/orders',          label: 'Orders',               icon: FileText },
          { href: '/wholesale/payments',        label: 'Payments',             icon: CreditCard },
          { href: '/wholesale/aging',           label: 'Aging Summary',        icon: BarChart2 },
          { href: '/customers',                 label: 'View Customers',       icon: Users },
          { href: '/wholesale/customers?new=1', label: 'Add a Customer',       icon: Plus },
          { href: '/wholesale/customers',       label: 'Customers',            icon: Users },
          { href: '/repeat-customers',          label: 'Repeat Customers',     icon: Users, requires: 'notEmployee' },
        ],
      },
      {
        subgroup: true,
        id: 'group:vendors',
        label: 'Vendors',
        icon: Building2,
        children: [
          { href: '/vendors',          label: 'Vendors',          icon: Building2 },
          { href: '/purchase-orders',  label: 'Purchase Orders',  icon: ShoppingCart },
          { href: '/vendor-ledger',    label: 'Vendor Ledger',    icon: BookOpen },
          { href: '/legacy-po',        label: 'Legacy PO Data',   icon: Archive },
          { href: '/legacy-invoices',  label: 'Legacy Invoices',  icon: FileText },
        ],
      },
    ],
  },
  {
    group: true,
    id: 'group:support',
    label: 'Support',
    icon: MessageSquare,
    children: [
      { href: '/mail',  label: 'Mail',               icon: Mail, requires: 'mail' },
      { href: '/cases', label: 'Resolution Center',  icon: FolderOpen },
      {
        subgroup: true,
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
      { href: '/oli', label: 'OLI', icon: Brain, requires: 'oli' },
    ],
  },
  {
    group: true,
    id: 'group:reports',
    label: 'Reports & Admin',
    icon: BarChart2,
    children: [
      { href: '/profitability', label: 'Profitability', icon: TrendingUp, requires: 'notEmployee' },
      { href: '/sales-stats',   label: 'Sales Stats',   icon: BarChart2, requires: 'notEmployee' },
      { href: '/return-rates',  label: 'Return Rates',  icon: RotateCcw, requires: 'notEmployee' },
      { href: '/transactions',  label: 'Transactions',  icon: CreditCard, requires: 'notEmployee' },
      {
        subgroup: true,
        id: 'group:system',
        label: 'System',
        icon: Settings,
        children: [
          { href: '/nori',        label: 'Nori',          icon: Bot },
          { href: '/gws-bot',     label: 'GWS Bot',       icon: ShoppingBasket },
          { href: '/cron-status', label: 'Cron Status',   icon: Activity },
          { href: '/audit',       label: 'Audit Log',     icon: ClipboardList },
          { href: '/activity',    label: 'User Activity', icon: Activity, requires: 'admin' },
        ],
      },
    ],
  },
]

/**
 * Default nav, split into the two desktop rows. Mobile renders the rows
 * concatenated in order.
 */
export const DEFAULT_NAV_ROWS: NavTopItem[][] = splitDefaultRows(NAV_ITEMS)

export const NAV_ROW_COUNT = DEFAULT_NAV_ROWS.length
