import type { Metadata } from 'next'
import Link from 'next/link'
import { cookies } from 'next/headers'
import { Package, ClipboardList, LayoutGrid, Tags, TrendingUp, Camera, Monitor, ChevronRight, ScanLine, BarChart2, Zap, Sparkles, MessageSquare } from 'lucide-react'
import type { ElementType } from 'react'
import { canAccessCsBeta, canAccessCsBetaAlerts, rolesFromCookieValues } from '@/lib/cs-beta/access'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

// /m is the phone home screen. Override the shared /m layout (Removal Photos manifest)
// for this page only, so iPhone "Add to Home Screen" from /m installs an "Openline"
// shortcut that launches here. Scope is "/" (see manifest) so login and the desktop
// pages the tiles open stay inside the standalone app.
export const metadata: Metadata = {
  title: 'Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  icons: { icon: '/icon.svg', apple: '/apple-touch-icon.png?v=3' },
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

type Tile = { href: string; label: string; icon: ElementType; tint: string; notEmployee?: boolean; csBeta?: boolean; chat?: boolean }

// Quick links. Tiles with an /m/* href open phone-first pages; the rest open the
// regular (desktop) pages. Reports pages are hidden from EMPLOYEE, mirroring the
// desktop nav's `notEmployee` rule (middleware would bounce them anyway).
// CS Beta is shown only to Admins and Marketplace CS agents (primary or secondary
// role) — the same gate as /cs-beta.
const TILES: Tile[] = [
  { href: '/m/scan',            label: 'SCAN',                   icon: ScanLine,      tint: 'bg-cyan-100 text-cyan-700' },
  { href: '/m/chat',            label: 'Team Chat',              icon: MessageSquare, tint: 'bg-blue-100 text-blue-600', chat: true },
  { href: '/m/fulfillment',     label: 'Fulfillment',            icon: Package,       tint: 'bg-amazon-blue/10 text-amazon-blue' },
  { href: '/m/shipping-manifest', label: 'Live Shipping Manifest', icon: ClipboardList, tint: 'bg-violet-100 text-violet-600', notEmployee: true },
  // Same access as the desktop Shipping Batches tab (any internal user).
  { href: '/m/auto-shipping-batches', label: 'Auto Shipping Batches', icon: Zap,      tint: 'bg-amber-100 text-amber-600' },
  { href: '/m/inventory',       label: 'View Stock',             icon: LayoutGrid,    tint: 'bg-emerald-100 text-emerald-600' },
  { href: '/m/marketplace-skus', label: 'Marketplace SKUs',       icon: Tags,          tint: 'bg-amber-100 text-amber-600' },
  { href: '/profitability',     label: 'Profitability',          icon: TrendingUp,    tint: 'bg-rose-100 text-rose-600', notEmployee: true },
  { href: '/m/sales-stats',     label: 'Sales Stats',            icon: BarChart2,     tint: 'bg-sky-100 text-sky-700', notEmployee: true },
  { href: '/m/cs-beta',         label: 'MAXIMUS',                icon: Sparkles,      tint: 'bg-indigo-100 text-indigo-600', csBeta: true },
]

export default async function MobileHome() {
  const cookieStore = cookies()
  const role = cookieStore.get('__role')?.value
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, role)
  const tiles = TILES.filter(t => {
    if (t.notEmployee && role === 'EMPLOYEE') return false
    if (t.csBeta && !canAccessCsBeta(roles)) return false
    if (t.chat && !roles.some(r => r === 'ADMIN' || r === 'EMPLOYEE')) return false
    return true
  })
  const csBetaAlertCount = canAccessCsBetaAlerts(roles)
    ? await prisma.csBetaEscalation.count({ where: { archivedAt: null } }).catch(() => 0)
    : 0

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+16px)]">
      <header className="bg-amazon-blue text-white px-4 pt-[calc(env(safe-area-inset-top)+16px)] pb-4">
        <h1 className="text-lg font-bold">Openline Mobile</h1>
        <p className="text-xs text-white/70 mt-0.5">Quick links</p>
      </header>

      <div className="p-3 grid grid-cols-2 gap-3">
        {tiles.map(t => (
          <Link
            key={t.href}
            href={t.href}
            className="flex flex-col items-center justify-center gap-2.5 aspect-square bg-white rounded-2xl p-3 shadow-sm active:bg-gray-100 active:scale-[0.98] transition"
          >
            <span className={`relative w-16 h-16 rounded-2xl flex items-center justify-center ${t.tint}`}>
              <t.icon size={32} />
              {t.csBeta && csBetaAlertCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center">
                  {csBetaAlertCount > 99 ? '99+' : csBetaAlertCount}
                </span>
              )}
            </span>
            <span className="text-sm font-semibold text-gray-900 text-center leading-tight">{t.label}</span>
          </Link>
        ))}
      </div>

      <div className="px-3 space-y-2">
        <h2 className="px-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400">More</h2>
        <Link href="/m/removals" className="flex items-center gap-3 bg-white rounded-xl p-4 shadow-sm active:bg-gray-50">
          <span className="w-10 h-10 rounded-lg bg-amazon-blue/10 text-amazon-blue flex items-center justify-center shrink-0"><Camera size={20} /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-gray-900">Removal Photos</span>
            <span className="block text-[12px] text-gray-500">Upload photos to a removal case</span>
          </span>
          <ChevronRight size={18} className="text-gray-300" />
        </Link>
      </div>

      <div className="px-3 pt-6">
        {/* Plain <a> so the desktop app loads fresh (its own shell/providers) */}
        <a href="/" className="flex items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white p-4 text-sm font-semibold text-gray-700 active:bg-gray-100">
          <Monitor size={18} />
          Go to full site
        </a>
      </div>
    </div>
  )
}
