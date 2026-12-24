'use client'
/**
 * Small shared kit for the phone-first /m pages (Marketplace SKUs, View Stock).
 * Matches the /m look (blue "Openline Mobile" header, rounded white cards,
 * bottom sheets) and phone rules: ≥44px touch targets, ≥16px form text so iOS
 * Safari never zooms on focus, and sheets capped to the dynamic viewport.
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { clsx } from 'clsx'
import { AlertCircle, ChevronLeft, Loader2, Search, X } from 'lucide-react'

// ─── Page chrome ─────────────────────────────────────────────────────────────

export function MobileHeader({ title, subtitle, right, children }: {
  title: string
  subtitle?: string
  right?: React.ReactNode
  /** Extra rows inside the sticky blue header (search, chips…). */
  children?: React.ReactNode
}) {
  return (
    <header className="sticky top-0 z-30 bg-amazon-blue text-white pt-[env(safe-area-inset-top)] shadow-sm">
      <div className="flex items-center gap-1 px-1.5 py-1.5">
        <Link href="/m" aria-label="Back to Openline Mobile" className="flex items-center justify-center w-11 h-11 rounded-xl active:bg-white/10">
          <ChevronLeft size={24} />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-white/60 leading-none">Openline Mobile</p>
          <h1 className="text-base font-bold truncate leading-tight mt-0.5">{title}</h1>
          {subtitle && <p className="text-[11px] text-white/70 truncate">{subtitle}</p>}
        </div>
        {right}
      </div>
      {children}
    </header>
  )
}

/** Round icon button for the blue header. */
export function HeaderButton({ onClick, label, children, disabled, badge }: {
  onClick: () => void; label: string; children: React.ReactNode; disabled?: boolean; badge?: number | string | null
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label}
      className="relative flex items-center justify-center w-11 h-11 rounded-xl active:bg-white/15 disabled:opacity-50">
      {children}
      {badge != null && badge !== 0 && (
        <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-400 text-[10px] font-bold text-gray-900 flex items-center justify-center">{badge}</span>
      )}
    </button>
  )
}

/** White search field that sits inside the blue header. */
export function HeaderSearch({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="px-3 pb-2.5">
      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
        <input
          type="search"
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          enterKeyHint="search"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="w-full h-11 rounded-xl bg-white text-gray-900 pl-9 pr-10 text-base placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-white/60"
        />
        {value && (
          <button type="button" onClick={() => onChange('')} aria-label="Clear search"
            className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center text-gray-400 active:text-gray-600">
            <X size={16} />
          </button>
        )}
      </div>
    </div>
  )
}

// ─── Sheets ──────────────────────────────────────────────────────────────────

/**
 * Bottom sheet. `full` makes it take (almost) the whole screen — used for the
 * bigger tools (convert / move / regrade / add-remove / templates).
 */
export function MSheet({ title, subtitle, onClose, children, footer, full, z = 50, icon }: {
  title: React.ReactNode
  subtitle?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
  footer?: React.ReactNode
  full?: boolean
  z?: 50 | 60 | 70
  icon?: React.ReactNode
}) {
  // Lock background scroll while a sheet is open.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  return (
    <div className={clsx('fixed inset-0 flex items-end justify-center bg-black/40', z === 50 ? 'z-50' : z === 60 ? 'z-[60]' : 'z-[70]')} onClick={onClose} data-ptr-ignore="">
      <div
        className={clsx('w-full max-w-lg bg-white rounded-t-2xl shadow-2xl flex flex-col', full ? 'h-[94dvh]' : 'max-h-[92dvh]')}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex justify-center pt-2 shrink-0"><span className="w-10 h-1 rounded-full bg-gray-300" /></div>
        <div className="flex items-center gap-2 pl-4 pr-1.5 py-1.5 border-b shrink-0">
          {icon}
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-bold text-gray-900 truncate">{title}</h3>
            {subtitle && <div className="text-[12px] text-gray-500 truncate">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-11 h-11 flex items-center justify-center rounded-xl active:bg-gray-100 text-gray-500">
            <X size={20} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain">{children}</div>
        {footer && <div className="border-t px-3 pt-3 pb-[calc(env(safe-area-inset-bottom)+12px)] shrink-0 bg-white">{footer}</div>}
      </div>
    </div>
  )
}

/**
 * Adapter for desktop modals that are already single-column (SN Lookup, the
 * Calculation Template manager): forces the modal panel to a full-width bottom
 * sheet and bumps form controls to 16px so iOS doesn't zoom. Markup/logic of
 * the wrapped component is untouched.
 */
export function PhoneModalFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className={clsx(
      // overlay (first child) → bottom-aligned; panel (its first child) → full-width sheet
      '[&>div]:!items-end [&>div]:!p-0',
      '[&>div>div]:!w-full [&>div>div]:!max-w-lg [&>div>div]:!max-h-[94dvh] [&>div>div]:!rounded-b-none [&>div>div]:!rounded-t-2xl',
      '[&_input:not([type=checkbox]):not([type=radio])]:!text-base [&_select]:!text-base [&_textarea]:!text-base',
      '[&_input:not([type=checkbox]):not([type=radio])]:!min-h-[44px] [&_select]:!min-h-[44px]',
    )}>
      {children}
    </div>
  )
}

/** Same 16px/44px control rules for an inline (non-modal) desktop component. */
export function PhoneControls({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={clsx(
      '[&_input:not([type=checkbox]):not([type=radio])]:!text-base [&_select]:!text-base [&_textarea]:!text-base',
      '[&_input:not([type=checkbox]):not([type=radio])]:!min-h-[44px] [&_select]:!min-h-[44px] [&_button]:min-h-[40px]',
      className,
    )}>
      {children}
    </div>
  )
}

// ─── Controls ────────────────────────────────────────────────────────────────

export const inputCls = 'w-full h-11 rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue disabled:bg-gray-100 disabled:text-gray-400'
export const selectCls = inputCls + ' pr-8'
export const textareaCls = 'w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-base font-mono text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue resize-none disabled:bg-gray-50'

export function Field({ label, required, children, hint }: { label: React.ReactNode; required?: boolean; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[12px] font-semibold text-gray-600 mb-1">
        {label}{required && <span className="text-red-500"> *</span>}
      </span>
      {children}
      {hint && <span className="block text-[11px] text-gray-400 mt-1">{hint}</span>}
    </label>
  )
}

type BtnTone = 'primary' | 'secondary' | 'danger' | 'dangerOutline' | 'success' | 'indigo' | 'dark'
const TONES: Record<BtnTone, string> = {
  primary: 'bg-amazon-blue text-white active:bg-blue-700',
  secondary: 'bg-white border border-gray-300 text-gray-700 active:bg-gray-100',
  danger: 'bg-red-600 text-white active:bg-red-700',
  dangerOutline: 'bg-white border border-red-300 text-red-600 active:bg-red-50',
  success: 'bg-emerald-600 text-white active:bg-emerald-700',
  indigo: 'bg-indigo-600 text-white active:bg-indigo-700',
  dark: 'bg-gray-800 text-white active:bg-gray-900',
}

export function Btn({ tone = 'secondary', busy, className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: BtnTone; busy?: boolean }) {
  return (
    <button type="button" {...rest}
      className={clsx('inline-flex items-center justify-center gap-1.5 h-11 px-4 rounded-xl text-sm font-semibold transition disabled:opacity-50', TONES[tone], className)}>
      {busy && <Loader2 size={16} className="animate-spin" />}
      {children}
    </button>
  )
}

/** iOS-style switch with a 44px hit area. */
export function Switch({ checked, onChange, disabled, label, color = 'bg-green-500' }: {
  checked: boolean; onChange: () => void; disabled?: boolean; label: string; color?: string
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} title={label} disabled={disabled} onClick={onChange}
      className="inline-flex items-center justify-center h-11 min-w-[52px] -my-2 disabled:opacity-50">
      <span className={clsx('relative inline-flex h-7 w-12 items-center rounded-full transition-colors', checked ? color : 'bg-gray-300')}>
        <span className={clsx('inline-block h-6 w-6 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[22px]' : 'translate-x-0.5')} />
      </span>
    </button>
  )
}

/** Big tappable checkbox (24px box inside a 44px target). */
export function TapCheck({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={e => { e.stopPropagation(); onChange() }}
      className="flex items-center justify-center w-11 h-11 -m-2 shrink-0 disabled:opacity-40">
      <span className={clsx('w-6 h-6 rounded-md border-2 flex items-center justify-center transition-colors',
        checked ? 'bg-amazon-blue border-amazon-blue text-white' : 'bg-white border-gray-300')}>
        {checked && <svg width="14" height="14" viewBox="0 0 12 12" fill="none"><path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>}
      </span>
    </button>
  )
}

/** Horizontal pill (tabs / filter chips). */
export function Chip({ active, onClick, children, className }: { active?: boolean; onClick: () => void; children: React.ReactNode; className?: string }) {
  return (
    <button type="button" onClick={onClick}
      className={clsx('shrink-0 inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-[13px] font-semibold border transition-colors',
        active ? 'bg-amazon-blue text-white border-amazon-blue' : 'bg-white text-gray-700 border-gray-300 active:bg-gray-100', className)}>
      {children}
    </button>
  )
}

/** Segmented control. */
export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { key: T; label: React.ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex bg-gray-200/70 rounded-xl p-1 gap-1">
      {options.map(o => (
        <button key={o.key} type="button" onClick={() => onChange(o.key)}
          className={clsx('flex-1 h-9 rounded-lg text-[13px] font-semibold transition-colors inline-flex items-center justify-center gap-1.5',
            value === o.key ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 active:text-gray-700')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

// ─── Feedback ────────────────────────────────────────────────────────────────

export function ErrorNote({ msg, onClose }: { msg: string; onClose?: () => void }) {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-700">
      <AlertCircle size={16} className="shrink-0 mt-0.5" />
      <span className="flex-1 break-words">{msg}</span>
      {onClose && <button type="button" onClick={onClose} aria-label="Dismiss" className="-m-2 w-10 h-10 flex items-center justify-center shrink-0"><X size={16} /></button>}
    </div>
  )
}

export function SuccessNote({ msg, onClose, autoHideMs }: { msg: string; onClose: () => void; autoHideMs?: number }) {
  useEffect(() => {
    if (!autoHideMs) return
    const t = setTimeout(onClose, autoHideMs)
    return () => clearTimeout(t)
  }, [onClose, autoHideMs])
  return (
    <div className="flex items-start gap-2 rounded-xl bg-green-50 border border-green-200 px-3 py-2.5 text-sm text-green-700">
      <span className="flex-1 break-words">{msg}</span>
      <button type="button" onClick={onClose} aria-label="Dismiss" className="-m-2 w-10 h-10 flex items-center justify-center shrink-0"><X size={16} /></button>
    </div>
  )
}

export function WarnNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 text-[13px] text-amber-800">
      <AlertCircle size={15} className="shrink-0 mt-0.5" />
      <div className="flex-1 break-words">{children}</div>
    </div>
  )
}

/** Key/value row used inside cards and sheets. */
export function KV({ k, children, className }: { k: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={clsx('flex items-center justify-between gap-3 min-h-[28px]', className)}>
      <span className="text-[12px] text-gray-500">{k}</span>
      <span className="text-[13px] text-gray-900 text-right">{children}</span>
    </div>
  )
}

/** First / Prev / "Page x of y" / Next / Last. */
export function Pager({ page, totalPages, onPage, rangeText }: { page: number; totalPages: number; onPage: (p: number) => void; rangeText?: React.ReactNode }) {
  if (totalPages <= 1) return rangeText ? <p className="text-center text-[12px] text-gray-500 py-2">{rangeText}</p> : null
  const b = 'h-11 min-w-[44px] px-3 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-700 active:bg-gray-100 disabled:opacity-40'
  return (
    <div className="py-3 space-y-2">
      {rangeText && <p className="text-center text-[12px] text-gray-500">{rangeText}</p>}
      <div className="flex items-center justify-center gap-1.5">
        <button type="button" className={b} onClick={() => onPage(1)} disabled={page === 1} aria-label="First page">«</button>
        <button type="button" className={b} onClick={() => onPage(Math.max(1, page - 1))} disabled={page === 1}>‹ Prev</button>
        <span className="px-2 text-[13px] text-gray-600 tabular-nums">{page} / {totalPages}</span>
        <button type="button" className={b} onClick={() => onPage(Math.min(totalPages, page + 1))} disabled={page === totalPages}>Next ›</button>
        <button type="button" className={b} onClick={() => onPage(totalPages)} disabled={page === totalPages} aria-label="Last page">»</button>
      </div>
    </div>
  )
}

/** Debounced product search with an inline (non-portal) result list. */
export function ProductPicker<P extends { id: string; sku: string; description: string; isSerializable?: boolean }>({
  selected, onSelect, onClear, endpoint = '/api/products?search=', placeholder = 'Search SKU or description…', showSerialPill, autoFocus,
}: {
  selected: P | null
  onSelect: (p: P) => void
  onClear: () => void
  endpoint?: string
  placeholder?: string
  showSerialPill?: boolean
  autoFocus?: boolean
}) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<P[]>([])
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!q.trim()) { setResults([]); return }
    const t = setTimeout(async () => {
      setLoading(true)
      try {
        const res = await fetch(`${endpoint}${encodeURIComponent(q.trim())}`)
        const d = await res.json()
        setResults(d.data ?? [])
      } catch { setResults([]) } finally { setLoading(false) }
    }, 250)
    return () => clearTimeout(t)
  }, [q, endpoint])

  if (selected) {
    return (
      <div className="flex items-center gap-2 min-h-[44px] rounded-xl border-2 border-green-400 bg-green-50 pl-3 pr-1 py-1">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-sm font-semibold text-green-800 truncate">{selected.sku}</p>
          <p className="text-[12px] text-green-700 truncate">{selected.description}</p>
        </div>
        <button type="button" onClick={() => { onClear(); setQ('') }} aria-label="Clear product" className="w-10 h-10 flex items-center justify-center text-green-500 active:text-red-500"><X size={18} /></button>
      </div>
    )
  }
  return (
    <div>
      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder} autoFocus={autoFocus}
          autoCorrect="off" autoCapitalize="off" spellCheck={false} className={inputCls + ' pl-9'} />
        {loading && <Loader2 size={16} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-gray-400" />}
      </div>
      {q.trim() && !loading && results.length === 0 && <p className="text-[12px] text-gray-400 mt-1.5 px-1">No products found</p>}
      {results.length > 0 && (
        <div className="mt-1.5 rounded-xl border border-gray-200 bg-white divide-y divide-gray-100 max-h-60 overflow-y-auto">
          {results.map(p => (
            <button key={p.id} type="button" onClick={() => { onSelect(p); setQ(''); setResults([]) }}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-left active:bg-blue-50 min-h-[48px]">
              <div className="min-w-0 flex-1">
                <p className="font-mono text-[13px] font-semibold text-gray-800 truncate">{p.sku}</p>
                <p className="text-[12px] text-gray-500 truncate">{p.description}</p>
              </div>
              {showSerialPill && p.isSerializable !== undefined && (
                <span className={clsx('shrink-0 text-[11px] px-2 py-0.5 rounded-full font-medium', p.isSerializable ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-500')}>
                  {p.isSerializable ? 'Serial' : 'Non-serial'}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
