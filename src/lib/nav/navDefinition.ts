/**
 * Top navigation — default structure (data definition).
 *
 * This is the single source of truth for what the TopNav shows when nobody has
 * customised it in Settings → Top Nav Management. A saved layout (see
 * ./navLayout.ts) only *rearranges* these items; it can never add pages that
 * aren't defined here. New items added here later automatically show up in
 * their default place even for saved layouts.
 *
 * IDs must stay stable: links are keyed by `href`, groups by `id`. Renaming a
 * group's `label` is safe; changing its `id` makes saved layouts treat it as a
 * brand-new group (and drop the old one).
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
 * group (e.g. Reports pages stay hidden from employees even if moved out).
 */
export type NavAccess = 'oli' | 'mail' | 'admin' | 'notEmployee'

export type NavLeaf = {
  href: string
  label: string
  icon: ElementType
  requires?: NavAccess
}
export type NavGroup = {
  group: true
  id: string
  label: string
  icon: ElementType
  children: NavLeaf[]
  requires?: NavAccess
}
export type NavTopItem = NavLeaf | NavGroup

export function isNavGroup(item: NavTopItem): item is NavGroup {
  return 'group' in item
}

/** Icon used for dropdown groups created in Settings (not defined in code). */
export const CUSTOM_GROUP_ICON: ElementType = FolderOpen

/** Number of top-level items on desktop row 1 in the default layout. */
const DEFAULT_ROW1_COUNT = 6

const NAV_ITEMS: NavTopItem[] = [
  // ── Row 1: Core daily operations ──────────────────────────────────────────
  {
    group: true,
    id: 'group:fulfillment',
    label: 'Fulfillment',
    icon: Package,
    children: [
      { href: '/unshipped-orders',    label: 'Order Fulfillment', icon: Package },
      { href: '/shipping-rules',      label: 'BM Shipping Rules', icon: Settings },
      { href: '/fba-shipments',       label: 'FBA Shipments',     icon: Truck },
      { href: '/lost-inbound-reimbursements', label: 'Lost Inbound Reimb.', icon: AlertCircle },
      { href: '/removal-shipments',   label: 'FBA Removals',      icon: PackageMinus },
      { href: '/removal-cases',       label: 'Removal Cases',     icon: AlertCircle },
    ],
  },
  { href: '/mail', label: 'Mail', icon: Mail, requires: 'mail' },
  {
    group: true,
    id: 'group:inventory',
    label: 'Inventory',
    icon: LayoutGrid,
    children: [
      { href: '/inventory',           label: 'View Stock',     icon: LayoutGrid },
      { href: '/inventory/add',       label: 'Add Inventory',  icon: Plus },
      { href: '/inventory/sn-lookup', label: 'SN Lookup',      icon: Search },
      { href: '/inventory/move',      label: 'Move Inventory', icon: ArrowRightLeft },
      { href: '/inventory/convert',   label: 'Convert SKU',    icon: Tag },
      { href: '/repair-orders',       label: 'Repair Orders',  icon: Wrench },
      { href: '/inventory/events',    label: 'Transaction History', icon: History },
      { href: '/inventory/migrate',   label: 'Migration Tool',      icon: Upload },
      { href: '/warehouse-supplies',  label: 'Warehouse Supplies',  icon: Boxes },
      { href: '/active-sheets',       label: 'ActiveSheets',        icon: Table2 },
      { href: '/legacy-po',           label: 'Legacy PO Data',      icon: Archive },
      { href: '/legacy-invoices',     label: 'Legacy Invoices',     icon: FileText },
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
      { href: '/repricing',           label: 'Repricing Feed',      icon: TrendingUp },
      { href: '/active-listing-pricing', label: 'Active Listing Pricing', icon: TrendingUp },
      { href: '/asin-analyzer',       label: 'ASIN Analyzer',        icon: Search },
      { href: '/description-guesser',  label: 'Description Guessing', icon: Sparkles },
      { href: '/po-line-items',       label: 'Backfill Cost Codes', icon: ListTodo },
    ],
  },
  { href: '/marketplace-skus', label: 'Marketplace SKUs', icon: Tags },
  {
    group: true,
    id: 'group:returns',
    label: 'Returns',
    icon: Undo2,
    children: [
      { href: '/returns/forecast',          label: 'MFN Returns Forecast', icon: TrendingUp },
      { href: '/process-returns',           label: 'Process Returns',     icon: PackageOpen },
      { href: '/incoming-return-labels',    label: 'Incoming Return Labels', icon: Truck },
      { href: '/marketplace-returns',       label: 'Marketplace Returns', icon: Undo2 },
      { href: '/wholesale/customer-rma',    label: 'Wholesale RMA',       icon: RotateCcw },
      { href: '/vendor-rma',               label: 'Vendor Returns',      icon: PackageMinus },
      { href: '/legacy-rma',              label: 'Legacy RMA',          icon: Archive },
      { href: '/free-replacements',        label: 'Free Replacements',   icon: RefreshCcw },
    ],
  },
  {
    group: true,
    id: 'group:vendors',
    label: 'Vendors',
    icon: Building2,
    children: [
      { href: '/vendors',         label: 'Vendors',         icon: Building2 },
      { href: '/purchase-orders', label: 'Purchase Orders', icon: ShoppingCart },
      { href: '/vendor-ledger',   label: 'Vendor Ledger',   icon: BookOpen },
    ],
  },
  // ── Row 2: Analytics, support & tools ─────────────────────────────────────
  {
    group: true,
    id: 'group:reports',
    label: 'Reports',
    icon: BarChart2,
    requires: 'notEmployee',
    children: [
      { href: '/profitability',      label: 'Profitability', icon: TrendingUp },
      { href: '/backmarket-financials', label: 'BM Financials', icon: BookOpen },
      { href: '/bm-unpaid-orders',   label: 'BM Unpaid Orders', icon: AlertCircle },
      { href: '/bm-cases',           label: 'BM Cases',         icon: MessageSquare },
      { href: '/sales-stats',        label: 'Sales Stats',   icon: BarChart2 },
      { href: '/return-rates',       label: 'Return Rates',  icon: RotateCcw },
      { href: '/fba-sales-report',   label: 'FBA Sales',     icon: BarChart2 },
      { href: '/shipping-manifest', label: 'Manifest',      icon: ClipboardList },
      { href: '/transactions',      label: 'Transactions',  icon: CreditCard },
      { href: '/amazon-refunds',    label: 'Review Amazon Refunds', icon: RotateCcw },
      { href: '/repeat-customers',  label: 'Repeat Customers', icon: Users },
      { href: '/fedex-bill-audit', label: 'Fedex Bill Auditing', icon: Receipt },
      { href: '/orphan-labels',      label: 'Orphaned Labels', icon: Ban },
      { href: '/label-print-history', label: 'Label Print History', icon: Printer },
      { href: '/activity',           label: 'User Activity',   icon: Activity, requires: 'admin' },
    ],
  },
  {
    group: true,
    id: 'group:customers',
    label: 'Customers',
    icon: Users,
    children: [
      { href: '/customers',                label: 'View Customers', icon: Users },
      { href: '/wholesale/customers?new=1', label: 'Add a Customer', icon: Plus },
    ],
  },
  { href: '/oli',              label: 'OLI',               icon: Brain, requires: 'oli' },
  { href: '/cases',            label: 'Resolution Center', icon: FolderOpen },
  {
    group: true,
    id: 'group:cs-beta',
    label: 'MAXIMUS',
    icon: Sparkles,
    requires: 'admin',
    children: [
      { href: '/cs-beta',         label: 'Inbox',  icon: Sparkles },
      { href: '/cs-beta/holdover', label: 'Holdover', icon: Settings },
      { href: '/cs-beta/alerts',  label: 'Alerts', icon: Bell, requires: 'admin' },
    ],
  },
  { href: '/serial-search',    label: 'Serial Search',    icon: Barcode },
  { href: '/device-diagnostics', label: 'Diagnostics',     icon: Smartphone },
  {
    group: true,
    id: 'group:special-tools',
    label: 'Special Tools',
    icon: Cpu,
    children: [
      { href: '/fba-refunds',       label: 'FBA Refunds',        icon: RefreshCcw },
      { href: '/chargeback-response', label: 'Chargeback Response', icon: FileText },
      { href: '/returns',            label: 'MFN Returns',        icon: RotateCcw },
      { href: '/shipping-templates', label: 'Shipping Templates', icon: Truck },
      { href: '/return-label',       label: 'Return Label',       icon: Printer },
      { href: '/outbound-label',     label: 'Outbound Label',     icon: Printer },
      { href: '/create-shipping-labels', label: 'Create Shipping Labels', icon: Truck },
      { href: '/create-listing',      label: 'Create Listing',     icon: PlusCircle },
      { href: '/bulk-listing',       label: 'Bulk Listing',       icon: List },
      { href: '/pricing-rules',      label: 'Pricing Rules',      icon: Tag },
      { href: '/sickw',             label: 'SICKW',              icon: Smartphone },
      { href: '/battery-health',     label: 'Battery Health Upload', icon: BatteryCharging },
      { href: '/bh-sort',           label: 'BH Sorting Tool',    icon: BatteryCharging },
      { href: '/unlock-codes',       label: 'Unlock Codes',       icon: KeyRound },
      { href: '/trg-ids',            label: 'TRG IDs',            icon: Hash },
      { href: '/audit',              label: 'Audit Log',          icon: ClipboardList },
      { href: '/cron-status',        label: 'Cron Status',        icon: Activity },
      { href: '/nori',               label: 'Nori',               icon: Bot },
      { href: '/gws-bot',            label: 'GWS Bot',            icon: ShoppingBasket },
      { href: '/renewed-asin-lookup', label: 'Renewed ASIN Lookup', icon: Search },
    ],
  },
  {
    group: true,
    id: 'group:wholesale',
    label: 'Wholesale',
    icon: Store,
    children: [
      { href: '/wholesale',            label: 'Dashboard',      icon: Store },
      { href: '/wholesale/customers', label: 'Customers',     icon: Users },
      { href: '/wholesale/orders',    label: 'Orders',         icon: FileText },
      { href: '/wholesale/payments',  label: 'Payments',       icon: CreditCard },
      { href: '/wholesale/aging',     label: 'Aging Summary',  icon: BarChart2 },
    ],
  },
]

/**
 * Default nav, split into the two desktop rows. Mobile renders the rows
 * concatenated in order.
 */
export const DEFAULT_NAV_ROWS: NavTopItem[][] = [
  NAV_ITEMS.slice(0, DEFAULT_ROW1_COUNT),
  NAV_ITEMS.slice(DEFAULT_ROW1_COUNT),
]

export const NAV_ROW_COUNT = DEFAULT_NAV_ROWS.length
