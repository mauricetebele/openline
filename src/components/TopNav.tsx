'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState, useEffect, useRef, useLayoutEffect, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  LogOut, ChevronDown, ChevronRight, Package, RotateCcw, Menu, X, Settings,
  Moon, Sun, Bell, AlertCircle, Languages, Sparkles, MessageSquare,
} from 'lucide-react'
import { useTheme } from '@/context/ThemeContext'
import { useLanguage } from '@/context/LanguageContext'
import { clsx } from 'clsx'
import { useAuth } from '@/context/AuthContext'
import { useChatDock } from '@/context/ChatContext'
import OrderSearchDropdown from './OrderSearchDropdown'
import SerialQuickLookup from './SerialQuickLookup'
import InventoryQuickSearch from './InventoryQuickSearch'
import {
  isNavGroup, isNavSubgroup, navLeavesOf,
  type NavGroup, type NavLeaf, type NavSubgroup, type NavTopItem,
} from '@/lib/nav/navDefinition'
import { filterNavForUser, resolveNavLayout } from '@/lib/nav/navLayout'
import { useNavLayout } from '@/lib/nav/useNavLayout'

// The nav structure is data: default in @/lib/nav/navDefinition, optionally
// rearranged by an admin in Settings → Top Nav Management (@/lib/nav/navLayout).

// Live badges follow the page, so regrouping in navDefinition.ts keeps them.
const DUE_TODAY_HREF = '/unshipped-orders'
const AMAZON_REFUNDS_HREF = '/amazon-refunds'
const CS_BETA_ALERTS_HREF = '/cs-beta/alerts'

function groupHasHref(item: NavGroup | NavSubgroup, href: string) {
  return navLeavesOf(item).some(leaf => leaf.href === href)
}

const DROPDOWN_WIDTH = 224
const FLYOUT_WIDTH = 224
const VIEW_PAD = 8

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

function placeDropdown(anchor: DOMRect, width: number, height: number) {
  const left = clamp(anchor.left, VIEW_PAD, Math.max(VIEW_PAD, window.innerWidth - width - VIEW_PAD))
  let top = anchor.bottom + 4
  if (top + height > window.innerHeight - VIEW_PAD) {
    top = Math.max(VIEW_PAD, anchor.top - height - 4)
  }
  return { top, left }
}

function placeFlyout(anchor: DOMRect, width: number, height: number) {
  let left = anchor.right + 4
  if (left + width > window.innerWidth - VIEW_PAD) left = anchor.left - width - 4
  left = clamp(left, VIEW_PAD, Math.max(VIEW_PAD, window.innerWidth - width - VIEW_PAD))
  let top = anchor.top
  if (top + height > window.innerHeight - VIEW_PAD) top = window.innerHeight - height - VIEW_PAD
  top = clamp(top, VIEW_PAD, Math.max(VIEW_PAD, window.innerHeight - height - VIEW_PAD))
  return { top, left }
}

function CountBadge({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <span className="ml-auto inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
      {count > 99 ? '99+' : count}
    </span>
  )
}

// ─── Dropdown group item ───────────────────────────────────────────────────────

function GroupItem({ item, isActive, onNavigate, badge, childBadges }: {
  item: NavGroup
  isActive: (href: string) => boolean
  onNavigate: () => void
  badge?: { count: number; color: string }
  childBadges?: Record<string, number>
}) {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState({ top: 0, left: 0 })
  const [openSubId, setOpenSubId] = useState<string | null>(null)
  const [flyCoords, setFlyCoords] = useState({ top: 0, left: 0 })
  const btnRef = useRef<HTMLButtonElement>(null!)
  const dropRef = useRef<HTMLDivElement>(null)
  const flyRef = useRef<HTMLDivElement>(null)
  const subBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const groupActive = navLeavesOf(item).some(c => isActive(c.href))
  const openSub = item.children.find((c): c is NavSubgroup => isNavSubgroup(c) && c.id === openSubId)

  function clearCloseTimer() {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  function closeAll() {
    clearCloseTimer()
    setOpen(false)
    setOpenSubId(null)
  }

  function openMenu() {
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      setCoords(placeDropdown(r, DROPDOWN_WIDTH, 320))
    }
    setOpen(true)
  }

  function openSubmenu(id: string) {
    clearCloseTimer()
    const btn = subBtnRefs.current[id]
    if (btn) setFlyCoords(placeFlyout(btn.getBoundingClientRect(), FLYOUT_WIDTH, 280))
    setOpenSubId(id)
  }

  function scheduleCloseSub() {
    clearCloseTimer()
    closeTimer.current = setTimeout(() => setOpenSubId(null), 160)
  }

  useLayoutEffect(() => {
    if (!open || !dropRef.current || !btnRef.current) return
    const height = dropRef.current.getBoundingClientRect().height
    setCoords(placeDropdown(btnRef.current.getBoundingClientRect(), DROPDOWN_WIDTH, height))
  }, [open, item.children.length])

  useLayoutEffect(() => {
    if (!openSubId || !flyRef.current) return
    const btn = subBtnRefs.current[openSubId]
    if (!btn) return
    const height = flyRef.current.getBoundingClientRect().height
    setFlyCoords(placeFlyout(btn.getBoundingClientRect(), FLYOUT_WIDTH, height))
  }, [openSubId, openSub?.children.length])

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      const t = e.target as Node
      if (btnRef.current?.contains(t) || dropRef.current?.contains(t) || flyRef.current?.contains(t)) return
      closeAll()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (openSubId) setOpenSubId(null)
        else {
          closeAll()
          btnRef.current?.focus()
        }
      }
    }
    function onReposition() {
      if (btnRef.current && dropRef.current) {
        setCoords(placeDropdown(btnRef.current.getBoundingClientRect(), DROPDOWN_WIDTH, dropRef.current.getBoundingClientRect().height))
      }
      if (openSubId && flyRef.current) {
        const btn = subBtnRefs.current[openSubId]
        if (btn) setFlyCoords(placeFlyout(btn.getBoundingClientRect(), FLYOUT_WIDTH, flyRef.current.getBoundingClientRect().height))
      }
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onReposition)
    window.addEventListener('scroll', onReposition, true)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onReposition, true)
    }
  }, [open, openSubId])

  useEffect(() => () => clearCloseTimer(), [])

  function focusMenuItem(delta: number) {
    const root = dropRef.current
    if (!root) return
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-nav-item]'))
    if (!nodes.length) return
    const i = nodes.findIndex(n => n === document.activeElement)
    const next = nodes[(i + delta + nodes.length) % nodes.length]
    next?.focus()
  }

  function onButtonKey(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openMenu()
      requestAnimationFrame(() => {
        dropRef.current?.querySelector<HTMLElement>('[data-nav-item]')?.focus()
      })
    } else if (e.key === 'Escape') {
      closeAll()
    }
  }

  function onMenuKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowDown') { e.preventDefault(); focusMenuItem(1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusMenuItem(-1) }
    else if (e.key === 'Home') {
      e.preventDefault()
      dropRef.current?.querySelector<HTMLElement>('[data-nav-item]')?.focus()
    } else if (e.key === 'ArrowRight') {
      const active = document.activeElement as HTMLElement | null
      const subId = active?.dataset.subgroupId
      if (subId) {
        e.preventDefault()
        openSubmenu(subId)
        requestAnimationFrame(() => flyRef.current?.querySelector<HTMLElement>('[data-nav-item]')?.focus())
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeAll()
      btnRef.current?.focus()
    }
  }

  function onFlyKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    const nodes = flyRef.current ? Array.from(flyRef.current.querySelectorAll<HTMLElement>('[data-nav-item]')) : []
    const i = nodes.findIndex(n => n === document.activeElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); nodes[(i + 1) % nodes.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); nodes[(i - 1 + nodes.length) % nodes.length]?.focus() }
    else if (e.key === 'ArrowLeft' || e.key === 'Escape') {
      e.preventDefault()
      const id = openSubId
      setOpenSubId(null)
      if (id) subBtnRefs.current[id]?.focus()
    }
  }

  function handleToggle() {
    if (open) closeAll()
    else openMenu()
  }

  function renderLeaf(child: NavLeaf, close: () => void) {
    const active = isActive(child.href)
    return (
      <Link
        key={child.href}
        href={child.href}
        data-nav-item
        role="menuitem"
        onClick={(e) => { if (!e.metaKey && !e.ctrlKey) { close(); onNavigate() } }}
        className={clsx(
          'flex items-center gap-2.5 px-3 py-2 text-sm transition-colors outline-none focus:bg-white/10',
          active
            ? 'bg-amazon-blue text-white'
            : 'text-gray-300 hover:bg-white/10 hover:text-white',
        )}
      >
        <child.icon size={14} />
        {child.label}
        <CountBadge count={childBadges?.[child.href] ?? 0} />
      </Link>
    )
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={handleToggle}
        onKeyDown={onButtonKey}
        className={clsx(
          'relative flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap',
          groupActive || open
            ? 'bg-amazon-blue text-white'
            : 'text-gray-300 hover:bg-white/10 hover:text-white',
        )}
      >
        <item.icon size={14} />
        {item.label}
        {badge && badge.count > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1">
            {badge.count > 99 ? '99+' : badge.count}
          </span>
        )}
        <ChevronDown size={12} className={clsx('transition-transform', open && 'rotate-180')} />
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={dropRef}
          role="menu"
          aria-label={item.label}
          tabIndex={-1}
          onKeyDown={onMenuKey}
          style={{ position: 'fixed', top: coords.top, left: coords.left, width: DROPDOWN_WIDTH }}
          className="bg-gray-900 border border-white/10 rounded-lg shadow-xl py-1 z-[9999] max-h-[min(70vh,32rem)] overflow-y-auto"
        >
          {item.children.map(child => {
            if (isNavSubgroup(child)) {
              const subActive = child.children.some(c => isActive(c.href))
              const subOpen = openSubId === child.id
              const subBadge = groupHasHref(child, CS_BETA_ALERTS_HREF)
                ? (childBadges?.[CS_BETA_ALERTS_HREF] ?? 0)
                : groupHasHref(child, AMAZON_REFUNDS_HREF)
                  ? (childBadges?.[AMAZON_REFUNDS_HREF] ?? 0)
                  : 0
              return (
                <button
                  key={child.id}
                  type="button"
                  data-nav-item
                  data-subgroup-id={child.id}
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={subOpen}
                  ref={el => { subBtnRefs.current[child.id] = el }}
                  onMouseEnter={() => openSubmenu(child.id)}
                  onMouseLeave={scheduleCloseSub}
                  onClick={() => (subOpen ? setOpenSubId(null) : openSubmenu(child.id))}
                  className={clsx(
                    'w-full flex items-center gap-2.5 px-3 py-2 text-sm transition-colors outline-none focus:bg-white/10',
                    subActive || subOpen
                      ? 'bg-white/10 text-white'
                      : 'text-gray-300 hover:bg-white/10 hover:text-white',
                  )}
                >
                  <child.icon size={14} />
                  <span className="flex-1 text-left">{child.label}</span>
                  <CountBadge count={subBadge} />
                  <ChevronRight size={12} className="text-gray-500" />
                </button>
              )
            }
            return renderLeaf(child, closeAll)
          })}
        </div>,
        document.body,
      )}

      {open && openSub && typeof document !== 'undefined' && createPortal(
        <div
          ref={flyRef}
          role="menu"
          aria-label={openSub.label}
          tabIndex={-1}
          onKeyDown={onFlyKey}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleCloseSub}
          style={{ position: 'fixed', top: flyCoords.top, left: flyCoords.left, width: FLYOUT_WIDTH }}
          className="bg-gray-900 border border-white/10 rounded-lg shadow-xl py-1 z-[10000] max-h-[min(70vh,32rem)] overflow-y-auto"
        >
          {openSub.children.map(child => renderLeaf(child, closeAll))}
        </div>,
        document.body,
      )}
    </>
  )
}

function MobileNavSection({ item, isActive, onNavigate, dueToday, csBetaAlerts, unreviewedRefunds }: {
  item: NavGroup
  isActive: (href: string) => boolean
  onNavigate: () => void
  dueToday: number
  csBetaAlerts: number
  unreviewedRefunds: number
}) {
  const groupActive = navLeavesOf(item).some(c => isActive(c.href))
  const [open, setOpen] = useState(groupActive)
  const [openSubs, setOpenSubs] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    for (const child of item.children) {
      if (isNavSubgroup(child) && child.children.some(c => isActive(c.href))) init[child.id] = true
    }
    return init
  })
  const badgeCount =
    groupHasHref(item, DUE_TODAY_HREF) ? dueToday
      : groupHasHref(item, AMAZON_REFUNDS_HREF) ? unreviewedRefunds
        : groupHasHref(item, CS_BETA_ALERTS_HREF) ? csBetaAlerts
          : 0

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className={clsx(
          'w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold transition-colors',
          groupActive || open ? 'text-white bg-white/5' : 'text-gray-300 hover:bg-white/10 hover:text-white',
        )}
      >
        <item.icon size={14} />
        <span className="flex-1 text-left">{item.label}</span>
        {badgeCount > 0 && (
          <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
            {badgeCount > 99 ? '99+' : badgeCount}
          </span>
        )}
        <ChevronDown size={14} className={clsx('transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-0.5 mb-1">
          {item.children.map(child => {
            if (isNavSubgroup(child)) {
              const subOpen = !!openSubs[child.id]
              const subActive = child.children.some(c => isActive(c.href))
              const subBadge = groupHasHref(child, CS_BETA_ALERTS_HREF) ? csBetaAlerts
                : groupHasHref(child, AMAZON_REFUNDS_HREF) ? unreviewedRefunds
                  : 0
              return (
                <div key={child.id} className="ml-2">
                  <button
                    type="button"
                    aria-expanded={subOpen}
                    onClick={() => setOpenSubs(prev => ({ ...prev, [child.id]: !prev[child.id] }))}
                    className={clsx(
                      'w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                      subActive || subOpen ? 'text-white' : 'text-gray-400 hover:bg-white/10 hover:text-white',
                    )}
                  >
                    <child.icon size={14} />
                    <span className="flex-1 text-left">{child.label}</span>
                    {subBadge > 0 && (
                      <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
                        {subBadge > 99 ? '99+' : subBadge}
                      </span>
                    )}
                    <ChevronDown size={12} className={clsx('transition-transform', subOpen && 'rotate-180')} />
                  </button>
                  {subOpen && child.children.map(leaf => {
                    const active = isActive(leaf.href)
                    const childCount = leaf.href === '/cs-beta/alerts' ? csBetaAlerts : 0
                    return (
                      <Link key={leaf.href} href={leaf.href} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) onNavigate() }}
                        className={clsx(
                          'flex items-center gap-3 pl-8 pr-4 py-2 rounded-lg text-sm font-medium transition-colors',
                          active ? 'bg-amazon-blue text-white' : 'text-gray-300 hover:bg-white/10 hover:text-white',
                        )}
                      >
                        <leaf.icon size={14} />{leaf.label}
                        <CountBadge count={childCount} />
                      </Link>
                    )
                  })}
                </div>
              )
            }
            const active = isActive(child.href)
            return (
              <Link key={child.href} href={child.href} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) onNavigate() }}
                className={clsx(
                  'flex items-center gap-3 px-4 py-2 rounded-lg text-sm font-medium transition-colors',
                  active ? 'bg-amazon-blue text-white' : 'text-gray-300 hover:bg-white/10 hover:text-white',
                )}
              >
                <child.icon size={14} />{child.label}
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ─── Dark Mode Toggle ──────────────────────────────────────────────────────────

function DarkModeToggle() {
  const { theme, toggle } = useTheme()
  return (
    <button
      type="button"
      onClick={toggle}
      title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      className="hidden lg:flex items-center justify-center w-8 h-8 rounded-md text-gray-400 hover:bg-white/10 hover:text-white transition-colors shrink-0"
    >
      {theme === 'dark'
        ? <Sun size={15} className="text-amber-400" />
        : <Moon size={15} />}
    </button>
  )
}

// ─── EN / ES Language Toggle ─────────────────────────────────────────────────

const LANG_SEGMENTS: Array<{ code: string; value: 'en' | 'es' | 'hybrid'; title: string }> = [
  { code: 'EN', value: 'en',     title: 'English' },
  { code: 'ES', value: 'es',     title: 'Español — translate the whole site' },
  { code: 'HY', value: 'hybrid', title: 'Hybrid — English, with a Spanish popup when you hover for 1s' },
]

function LanguageToggle() {
  const { lang, setLang } = useLanguage()
  return (
    <div data-no-translate className="hidden lg:flex items-center gap-0.5 h-8 px-0.5 rounded-md bg-white/5 shrink-0">
      {LANG_SEGMENTS.map(s => (
        <button
          key={s.value}
          type="button"
          onClick={() => setLang(s.value)}
          title={s.title}
          className={clsx(
            'px-1.5 h-6 rounded text-[11px] font-bold tracking-wide transition-colors',
            lang === s.value ? 'bg-white/20 text-white' : 'text-gray-400 hover:text-white',
          )}
        >
          {s.code}
        </button>
      ))}
    </div>
  )
}

function MobileLanguageToggle() {
  const { lang, setLang } = useLanguage()
  return (
    <div data-no-translate className="flex items-center gap-2 px-3 py-2">
      <Languages size={14} className="text-gray-300 shrink-0" />
      <div className="flex items-center gap-1">
        {LANG_SEGMENTS.map(s => (
          <button
            key={s.value}
            type="button"
            onClick={() => setLang(s.value)}
            className={clsx(
              'px-2 py-1 rounded text-xs font-bold tracking-wide transition-colors',
              lang === s.value ? 'bg-amazon-blue text-white' : 'text-gray-400 hover:text-white',
            )}
          >
            {s.code}
          </button>
        ))}
      </div>
    </div>
  )
}

// Docked Team Chat button. Lives in the nav (no floating bubble); opens the chat
// panel on click, closes (redocks) when clicked again, and "pops" (a quick scale +
// ping ring) whenever a new message arrives so it draws the eye without stealing
// focus. Only shown to internal chat users.
function ChatDockButton({ mobile = false }: { mobile?: boolean }) {
  const { isInternal, open, toggle, unread, pop } = useChatDock()
  const [popping, setPopping] = useState(false)
  const initialPop = useRef(pop)
  useEffect(() => {
    if (pop === initialPop.current) return
    setPopping(true)
    const t = setTimeout(() => setPopping(false), 700)
    return () => clearTimeout(t)
  }, [pop])
  if (!isInternal) return null
  return (
    <button type="button" onClick={toggle} title="Team Chat"
      className={clsx(
        'relative flex items-center justify-center rounded-md transition-transform shrink-0',
        mobile ? 'w-9 h-9' : 'w-8 h-8',
        open ? 'bg-amazon-blue text-white' : 'text-gray-300 hover:bg-white/10 hover:text-white',
        popping && 'scale-110',
      )}>
      <MessageSquare size={mobile ? 18 : 16} />
      {unread > 0 && (
        <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
      {popping && <span className="pointer-events-none absolute inset-0 rounded-md ring-2 ring-amazon-blue animate-ping" />}
    </button>
  )
}

// ─── Main TopNav ───────────────────────────────────────────────────────────────

export default function TopNav() {
  const pathname = usePathname()
  const { user, signOut } = useAuth()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [storeLogo, setStoreLogo] = useState<string | null>(null)
  const [dueToday, setDueToday] = useState(0)
  const [unreadAlerts, setUnreadAlerts] = useState(0)
  const [unreviewedRefunds, setUnreviewedRefunds] = useState(0)
  const [csBetaAlerts, setCsBetaAlerts] = useState(0)
  const navLayout = useNavLayout()

  // Fetch store logo — validate it actually loads before using
  useEffect(() => {
    fetch('/api/store-settings')
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (d?.logoBase64 && typeof d.logoBase64 === 'string' && d.logoBase64.startsWith('data:image')) {
          const img = new Image()
          img.onload = () => setStoreLogo(d.logoBase64)
          img.src = d.logoBase64
        }
      })
      .catch(() => {})
  }, [])

  // Fetch due-today count for Fulfillment badge
  useEffect(() => {
    function fetchDueToday() {
      fetch('/api/orders/due-today')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.count !== undefined) setDueToday(d.count) })
        .catch(() => {})
    }
    fetchDueToday()
    const interval = setInterval(fetchDueToday, 60_000)
    return () => clearInterval(interval)
  }, [])

  // Fetch unreviewed Amazon refunds count for the Reports badge
  useEffect(() => {
    function fetchUnreviewed() {
      fetch('/api/amazon-refunds/unreviewed-count')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.count !== undefined) setUnreviewedRefunds(d.count) })
        .catch(() => {})
    }
    fetchUnreviewed()
    const interval = setInterval(fetchUnreviewed, 60_000)
    return () => clearInterval(interval)
  }, [])

  // Fetch unread alerts count for bell badge
  useEffect(() => {
    function fetchUnread() {
      fetch('/api/alerts/unread-count')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.count !== undefined) setUnreadAlerts(d.count) })
        .catch(() => {})
    }
    fetchUnread()
    const interval = setInterval(fetchUnread, 60_000)
    return () => clearInterval(interval)
  }, [])

  // Unarchived CS Beta escalation alerts — ADMIN only.
  useEffect(() => {
    if (user?.role !== 'ADMIN') {
      setCsBetaAlerts(0)
      return
    }
    function fetchCsBetaAlerts() {
      fetch('/api/cs-beta/alerts/unarchived-count')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.count !== undefined) setCsBetaAlerts(d.count) })
        .catch(() => {})
    }
    fetchCsBetaAlerts()
    const interval = setInterval(fetchCsBetaAlerts, 60_000)
    window.addEventListener('cs-beta-alerts-changed', fetchCsBetaAlerts)
    return () => {
      clearInterval(interval)
      window.removeEventListener('cs-beta-alerts-changed', fetchCsBetaAlerts)
    }
  }, [user?.role])

  function isActive(href: string) {
    const path = href.split('?')[0]  // strip query string for active check
    if (path === '/wholesale') return pathname === '/wholesale'
    if (path === '/cs-beta') return pathname === '/cs-beta'
    return pathname.startsWith(path)
  }

  // Close mobile menu on route change
  useEffect(() => { setMobileOpen(false) }, [pathname])

  // REVIEWER role sees only Removal Cases; everyone else gets the (possibly
  // admin-customised) nav with items removed by permission — see `requires` in
  // @/lib/nav/navDefinition (OLI access, Mail assignment, ADMIN-only Customer
  // Service, Reports hidden from EMPLOYEE).
  const navRows: NavTopItem[][] = user?.role === 'REVIEWER'
    ? [[{ href: '/removal-cases', label: 'Removal Cases', icon: AlertCircle }]]
    : filterNavForUser(resolveNavLayout(navLayout), user)

  // Desktop shows one bar per row; mobile lists all rows in order.
  const row1Items = navRows[0] ?? []
  const row2Items = navRows.slice(1).flat()
  const mainItems = navRows.flat()

  function groupBadge(item: NavGroup) {
    if (groupHasHref(item, DUE_TODAY_HREF) && dueToday > 0) return { count: dueToday, color: 'red' }
    if (groupHasHref(item, AMAZON_REFUNDS_HREF) && unreviewedRefunds > 0) return { count: unreviewedRefunds, color: 'red' }
    if (groupHasHref(item, CS_BETA_ALERTS_HREF) && csBetaAlerts > 0) return { count: csBetaAlerts, color: 'red' }
    return undefined
  }

  function groupChildBadges(item: NavGroup) {
    const badges: Record<string, number> = {}
    if (groupHasHref(item, CS_BETA_ALERTS_HREF) && csBetaAlerts > 0) badges[CS_BETA_ALERTS_HREF] = csBetaAlerts
    if (groupHasHref(item, AMAZON_REFUNDS_HREF) && unreviewedRefunds > 0) badges[AMAZON_REFUNDS_HREF] = unreviewedRefunds
    return Object.keys(badges).length ? badges : undefined
  }

  function renderFlatLink(item: NavLeaf) {
    const active = isActive(item.href)
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={(e) => { if (!e.metaKey && !e.ctrlKey) setMobileOpen(false) }}
        className={clsx(
          'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap',
          active
            ? 'bg-amazon-blue text-white'
            : 'text-gray-300 hover:bg-white/10 hover:text-white',
        )}
      >
        <item.icon size={14} />
        {item.label}
        {item.href === DUE_TODAY_HREF && dueToday > 0 && (
          <span className="ml-1 inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
            {dueToday > 99 ? '99+' : dueToday}
          </span>
        )}
        {(item.href === '/cs-beta' || item.href === '/cs-beta/alerts') && csBetaAlerts > 0 && (
          <span className="ml-1 inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
            {csBetaAlerts > 99 ? '99+' : csBetaAlerts}
          </span>
        )}
      </Link>
    )
  }

  return (
    <header className="sticky top-0 z-30 bg-gradient-to-b from-amazon-dark to-[#1a1f2e] text-white shadow-lg overflow-x-hidden">
      {/* Row 1: Logo, search boxes, controls */}
      <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 h-12 border-b border-white/[0.06] min-w-0">

        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 mr-2 shrink-0 group">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 40" fill="none" className="h-7 w-auto shrink-0">
            <defs><linearGradient id="lg" x1="0" y1="1" x2="1" y2="0"><stop offset="0%" stopColor="#1B5EA6"/><stop offset="100%" stopColor="#C1342C"/></linearGradient></defs>
            <path d="M10 28 C20 34, 38 6, 50 12" stroke="url(#lg)" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
            <circle cx="9" cy="27.5" r="5.5" stroke="#1B5EA6" strokeWidth="2" fill="none"/><circle cx="9" cy="27.5" r="1.8" fill="#1B5EA6"/>
            <circle cx="50.5" cy="12" r="6" stroke="#C1342C" strokeWidth="2" fill="none"/><circle cx="50.5" cy="12" r="2" fill="#C1342C"/>
          </svg>
          <div className="flex flex-col leading-tight">
            <span className="text-white font-bold text-[13px] leading-none tracking-wide">OPEN LINE</span>
            <span className="text-[#C1342C] font-bold text-[10px] leading-none tracking-[0.15em]">MOBILITY</span>
          </div>
        </Link>

        <div className="hidden lg:block w-px h-6 bg-white/10 shrink-0" />

        <div className="flex-1" />

        {/* Search bar group — desktop */}
        <div className="hidden lg:flex items-center gap-2 shrink-0">
          <InventoryQuickSearch />
          <SerialQuickLookup />
          <OrderSearchDropdown />
        </div>

        <div className="hidden lg:block w-px h-6 bg-white/10 shrink-0 ml-1" />

        {/* Language toggle — desktop */}
        <LanguageToggle />

        {/* Dark mode toggle — desktop */}
        <DarkModeToggle />

        {/* Ask AI — opens the assistant panel (admin only) */}
        {user?.role === 'ADMIN' && (
          <button type="button" title="Ask AI"
            onClick={() => window.dispatchEvent(new Event('open-ask-ai'))}
            className="hidden lg:flex items-center gap-1.5 h-8 px-2.5 rounded-md text-gray-300 hover:bg-white/10 hover:text-white transition-colors shrink-0 text-sm font-medium">
            <Sparkles size={16} /> Ask AI
          </button>
        )}

        {/* Settings gear — desktop */}
        <Link href="/settings" title="Settings"
          className={clsx(
            'hidden lg:flex items-center justify-center w-8 h-8 rounded-md transition-colors shrink-0',
            isActive('/settings') ? 'bg-amazon-blue text-white' : 'text-gray-400 hover:bg-white/10 hover:text-white',
          )}>
          <Settings size={16} />
        </Link>

        {/* Alerts bell — desktop */}
        <Link href="/alerts" title="Alerts"
          className={clsx(
            'hidden lg:flex items-center justify-center w-8 h-8 rounded-md transition-colors shrink-0 relative',
            isActive('/alerts') ? 'bg-amazon-blue text-white' : 'text-gray-400 hover:bg-white/10 hover:text-white',
          )}>
          <Bell size={16} />
          {unreadAlerts > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1">
              {unreadAlerts > 99 ? '99+' : unreadAlerts}
            </span>
          )}
        </Link>

        {/* Team Chat — docked, desktop */}
        <div className="hidden lg:flex">
          <ChatDockButton />
        </div>

        {/* User — desktop */}
        <div className="hidden lg:flex items-center gap-3 shrink-0 ml-1">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-full bg-gradient-to-br from-amazon-orange to-orange-600 flex items-center justify-center text-xs font-bold text-white uppercase shrink-0 shadow-sm">
              {user?.email?.[0] ?? '?'}
            </div>
            <span className="text-xs text-gray-300 max-w-[140px] truncate">
              {user?.name ?? user?.email?.split('@')[0]}
            </span>
          </div>
          <button
            onClick={signOut}
            className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors"
          >
            <LogOut size={13} />
            Sign out
          </button>
        </div>

        {/* Mobile alert indicators + hamburger */}
        <div className="lg:hidden flex items-center gap-1 ml-auto">
          {/* Orders due out today */}
          {dueToday > 0 && (
            <Link href="/unshipped-orders" title="Orders due out today"
              className="relative flex items-center justify-center w-9 h-9 rounded-md text-gray-300 hover:bg-white/10 hover:text-white transition-colors">
              <Package size={18} />
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1">
                {dueToday > 99 ? '99+' : dueToday}
              </span>
            </Link>
          )}
          {/* Amazon refunds to review */}
          {unreviewedRefunds > 0 && user?.role !== 'EMPLOYEE' && (
            <Link href="/amazon-refunds" title="Amazon refunds to review"
              className="relative flex items-center justify-center w-9 h-9 rounded-md text-gray-300 hover:bg-white/10 hover:text-white transition-colors">
              <RotateCcw size={18} />
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1">
                {unreviewedRefunds > 99 ? '99+' : unreviewedRefunds}
              </span>
            </Link>
          )}
          {/* Alerts bell */}
          <Link href="/alerts" title="Alerts"
            className="relative flex items-center justify-center w-9 h-9 rounded-md text-gray-300 hover:bg-white/10 hover:text-white transition-colors">
            <Bell size={18} />
            {unreadAlerts > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1">
                {unreadAlerts > 99 ? '99+' : unreadAlerts}
              </span>
            )}
          </Link>
          {/* Team Chat — docked, mobile */}
          <ChatDockButton mobile />
          {/* Hamburger */}
          <button
            onClick={() => setMobileOpen(v => !v)}
            className="text-white/80 hover:text-white h-11 w-11 inline-flex items-center justify-center"
            aria-label="Toggle navigation"
          >
            {mobileOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>

      {/* Row 2: Desktop navigation links — top row */}
      <nav className="hidden lg:flex items-center gap-0.5 px-4 h-10 overflow-x-auto scrollbar-hide border-b border-white/[0.06]">
        {row1Items.map((item) => {
          if (isNavGroup(item)) {
            return (
              <GroupItem
                key={item.id}
                item={item}
                isActive={isActive}
                onNavigate={() => {}}
                badge={groupBadge(item)}
                childBadges={groupChildBadges(item)}
              />
            )
          }
          return renderFlatLink(item)
        })}
      </nav>

      {/* Row 3: Desktop navigation links — bottom row */}
      {row2Items.length > 0 && (
      <nav className="hidden lg:flex items-center gap-0.5 px-4 h-10 overflow-x-auto scrollbar-hide">
        {row2Items.map((item) => {
          if (isNavGroup(item)) {
            return (
              <GroupItem
                key={item.id}
                item={item}
                isActive={isActive}
                onNavigate={() => {}}
                badge={groupBadge(item)}
                childBadges={groupChildBadges(item)}
              />
            )
          }
          return renderFlatLink(item)
        })}

      </nav>
      )}

      {/* Mobile dropdown menu */}
      {mobileOpen && (
        <nav className="lg:hidden bg-gray-900 border-t border-white/10 px-3 py-3 space-y-1 max-h-[80vh] overflow-y-auto">
          {/* Mobile inventory search, serial lookup & order search */}
          <div className="pb-2 mb-1 border-b border-white/10 space-y-2">
            <InventoryQuickSearch mobile />
            <SerialQuickLookup mobile />
            <OrderSearchDropdown mobile />
          </div>
          {mainItems.map((item) => {
            if (isNavGroup(item)) {
              return (
                <MobileNavSection
                  key={item.id}
                  item={item}
                  isActive={isActive}
                  onNavigate={() => setMobileOpen(false)}
                  dueToday={dueToday}
                  csBetaAlerts={csBetaAlerts}
                  unreviewedRefunds={unreviewedRefunds}
                />
              )
            }
            const active = isActive(item.href)
            return (
              <Link key={item.href} href={item.href} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) setMobileOpen(false) }}
                className={clsx(
                  'flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                  active ? 'bg-amazon-blue text-white' : 'text-gray-300 hover:bg-white/10 hover:text-white',
                )}
              >
                <item.icon size={14} />{item.label}
                {item.href === DUE_TODAY_HREF && dueToday > 0 && (
                  <span className="ml-auto inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
                    {dueToday > 99 ? '99+' : dueToday}
                  </span>
                )}
                {(item.href === '/cs-beta' || item.href === '/cs-beta/alerts') && csBetaAlerts > 0 && (
                  <span className="ml-auto inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
                    {csBetaAlerts > 99 ? '99+' : csBetaAlerts}
                  </span>
                )}
              </Link>
            )
          })}

          {/* Settings link in mobile */}
          <div className="border-t border-white/10 pt-2 mt-1">
            {user?.role === 'ADMIN' && (
              <button type="button" onClick={() => { setMobileOpen(false); window.dispatchEvent(new Event('open-ask-ai')) }}
                className="w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-gray-300 hover:bg-white/10 hover:text-white transition-colors">
                <Sparkles size={14} /> Ask AI
              </button>
            )}
            <Link href="/settings" onClick={(e) => { if (!e.metaKey && !e.ctrlKey) setMobileOpen(false) }}
              className={clsx(
                'flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors',
                isActive('/settings') ? 'bg-amazon-blue text-white' : 'text-gray-300 hover:bg-white/10 hover:text-white',
              )}
            >
              <Settings size={14} /> Settings
            </Link>
            <MobileLanguageToggle />
          </div>

          {/* User row */}
          <div className="border-t border-white/10 pt-3 mt-2 px-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-full bg-amazon-orange flex items-center justify-center text-xs font-bold text-white uppercase">
                {user?.email?.[0] ?? '?'}
              </div>
              <div>
                <p className="text-xs font-semibold text-white">{user?.name ?? user?.email?.split('@')[0]}</p>
                <p className="text-[10px] text-gray-400">{user?.email}</p>
              </div>
            </div>
            <button onClick={signOut} className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white">
              <LogOut size={13} /> Sign out
            </button>
          </div>
        </nav>
      )}
    </header>
  )
}
