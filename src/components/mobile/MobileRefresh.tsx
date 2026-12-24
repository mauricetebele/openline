'use client'
/**
 * Shared pull-to-refresh for phone surfaces (/m/*, mobile CS Beta).
 *
 * Pages register a reload with useRegisterMobileRefresh so client-fetched
 * views actually update. If nothing is registered, children remount as a
 * fallback. The gesture only starts at the top of the page scroller and
 * ignores nested sheets, dialogs, textareas, and horizontal swipes.
 */
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import {
  PTR_HOLD_PX, PTR_MIN_SPIN_MS, isDownwardPull, isHorizontalSwipe,
  pullProgress, resistedPull, shouldCommitRefresh,
} from '@/lib/pull-to-refresh'

type RefreshHandler = () => void | Promise<void>

type MobileRefreshContextValue = {
  register: (handler: RefreshHandler) => () => void
}

const MobileRefreshContext = createContext<MobileRefreshContextValue | null>(null)

export function useRegisterMobileRefresh(handler: RefreshHandler) {
  const ctx = useContext(MobileRefreshContext)
  const handlerRef = useRef(handler)
  handlerRef.current = handler

  useEffect(() => {
    if (!ctx) return
    return ctx.register(() => handlerRef.current())
  }, [ctx])
}

function isTouchLikeDevice() {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0
}

function overflowYScrollable(el: HTMLElement) {
  const st = getComputedStyle(el)
  const oy = st.overflowY
  if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') return false
  return el.scrollHeight > el.clientHeight + 1
}

function nearestVerticalScroller(from: EventTarget | null): HTMLElement | Window {
  let el: HTMLElement | null =
    from instanceof HTMLElement ? from
      : from instanceof Node ? from.parentElement
        : null
  while (el && el !== document.documentElement) {
    if (el !== document.body && overflowYScrollable(el)) return el
    el = el.parentElement
  }
  return window
}

function scrollerTop(scroller: HTMLElement | Window) {
  if (!(scroller instanceof HTMLElement)) {
    return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0
  }
  return scroller.scrollTop
}

function isIgnoredTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false
  if (target.closest('textarea, [contenteditable="true"], [contenteditable=""], [data-ptr-ignore]')) return true
  if (target.closest('[role="dialog"], [aria-modal="true"]')) return true
  // Full-screen / overlay layers (bottom sheets, label panels, photo lightboxes).
  const overlay = target.closest('.fixed')
  if (overlay instanceof HTMLElement) {
    const st = getComputedStyle(overlay)
    if (st.position === 'fixed') return true
  }
  return false
}

function overlayLockActive() {
  if (document.body.style.overflow === 'hidden') return true
  if (document.documentElement.style.overflow === 'hidden') return true
  return false
}

export function MobileRefreshShell({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const handlersRef = useRef(new Set<RefreshHandler>())
  const [epoch, setEpoch] = useState(0)
  const [enabled, setEnabled] = useState(false)
  const [pull, setPull] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const pullRef = useRef(0)
  const refreshingRef = useRef(false)
  const trackingRef = useRef(false)
  const lockedRef = useRef<'none' | 'pull' | 'cancel'>('none')
  const startXRef = useRef(0)
  const startYRef = useRef(0)
  const scrollerRef = useRef<HTMLElement | Window>(typeof window === 'undefined' ? (null as unknown as Window) : window)

  const register = useCallback((handler: RefreshHandler) => {
    handlersRef.current.add(handler)
    return () => { handlersRef.current.delete(handler) }
  }, [])

  const ctx = useMemo(() => ({ register }), [register])

  useEffect(() => {
    const sync = () => setEnabled(isTouchLikeDevice())
    sync()
    const mq = window.matchMedia('(pointer: coarse)')
    mq.addEventListener?.('change', sync)
    return () => mq.removeEventListener?.('change', sync)
  }, [])

  // Stop iOS rubber-banding and Chrome's native PTR from fighting this gesture.
  useEffect(() => {
    if (!enabled) return
    const html = document.documentElement
    const body = document.body
    const prevHtml = html.style.overscrollBehaviorY
    const prevBody = body.style.overscrollBehaviorY
    html.style.overscrollBehaviorY = 'none'
    body.style.overscrollBehaviorY = 'none'
    return () => {
      html.style.overscrollBehaviorY = prevHtml
      body.style.overscrollBehaviorY = prevBody
    }
  }, [enabled])

  const runRefresh = useCallback(async () => {
    if (refreshingRef.current) return
    refreshingRef.current = true
    setRefreshing(true)
    setDragging(false)
    setPull(PTR_HOLD_PX)
    pullRef.current = PTR_HOLD_PX
    const started = Date.now()
    try {
      const handlers = Array.from(handlersRef.current)
      if (handlers.length > 0) {
        // Reload client-fetched page data first so a later RSC refresh cannot
        // abort those in-flight requests and leave the spinner hanging.
        let timer = 0
        try {
          await Promise.race([
            Promise.all(handlers.map(h => Promise.resolve().then(() => h()))),
            new Promise((_, reject) => {
              timer = window.setTimeout(() => reject(new Error('refresh timeout')), 12_000)
            }),
          ])
        } finally {
          window.clearTimeout(timer)
        }
      } else {
        setEpoch(n => n + 1)
      }
      router.refresh()
    } catch {
      // Page-level loaders already surface their own errors.
    } finally {
      const wait = PTR_MIN_SPIN_MS - (Date.now() - started)
      if (wait > 0) await new Promise(r => setTimeout(r, wait))
      refreshingRef.current = false
      setRefreshing(false)
      setPull(0)
      pullRef.current = 0
    }
  }, [router])

  useEffect(() => {
    if (!enabled) return

    const onStart = (e: TouchEvent) => {
      if (refreshingRef.current || e.touches.length !== 1) return
      if (overlayLockActive() || isIgnoredTarget(e.target)) return
      const scroller = nearestVerticalScroller(e.target)
      if (scrollerTop(scroller) > 1) return
      const t = e.touches[0]
      trackingRef.current = true
      lockedRef.current = 'none'
      startXRef.current = t.clientX
      startYRef.current = t.clientY
      scrollerRef.current = scroller
    }

    const onMove = (e: TouchEvent) => {
      if (!trackingRef.current || refreshingRef.current || e.touches.length !== 1) return
      const t = e.touches[0]
      const dx = t.clientX - startXRef.current
      const dy = t.clientY - startYRef.current

      if (lockedRef.current === 'none') {
        if (isHorizontalSwipe(dx, dy) || dy < -PTR_HOLD_PX / 8) {
          lockedRef.current = 'cancel'
          trackingRef.current = false
          return
        }
        if (!isDownwardPull(dx, dy)) return
        if (scrollerTop(scrollerRef.current) > 1) {
          lockedRef.current = 'cancel'
          trackingRef.current = false
          return
        }
        lockedRef.current = 'pull'
        setDragging(true)
      }

      if (lockedRef.current !== 'pull') return
      if (e.cancelable) e.preventDefault()
      const next = resistedPull(dy)
      pullRef.current = next
      setPull(next)
    }

    const onEnd = () => {
      if (!trackingRef.current && lockedRef.current !== 'pull') {
        lockedRef.current = 'none'
        return
      }
      const shouldRefresh = lockedRef.current === 'pull' && shouldCommitRefresh(pullRef.current)
      trackingRef.current = false
      lockedRef.current = 'none'
      setDragging(false)
      if (shouldRefresh) {
        void runRefresh()
      } else if (!refreshingRef.current) {
        pullRef.current = 0
        setPull(0)
      }
    }

    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchmove', onMove, { passive: false })
    document.addEventListener('touchend', onEnd)
    document.addEventListener('touchcancel', onEnd)
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', onEnd)
    }
  }, [enabled, runRefresh])

  const progress = refreshing ? 1 : pullProgress(pull)
  const showIndicator = pull > 2 || refreshing
  const translate = refreshing ? PTR_HOLD_PX : pull

  return (
    <MobileRefreshContext.Provider value={ctx}>
      <div
        className="relative min-h-[inherit]"
        data-mobile-ptr=""
        data-ptr-state={refreshing ? 'refreshing' : pull > 2 ? 'pulling' : 'idle'}
        style={{ overscrollBehaviorY: enabled ? 'none' : undefined }}
      >
        <div
          aria-hidden={!showIndicator}
          className="pointer-events-none absolute left-0 right-0 z-40 flex justify-center"
          style={{
            top: 'calc(env(safe-area-inset-top) + 8px)',
            opacity: showIndicator ? Math.max(0.35, progress) : 0,
            transform: `translate3d(0, ${Math.max(0, translate - 36)}px, 0)`,
            transition: dragging ? 'none' : 'opacity 160ms ease, transform 180ms ease',
          }}
        >
          <div
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-amazon-blue shadow-md ring-1 ring-black/5"
            role="status"
            aria-live="polite"
            aria-label={refreshing ? 'Refreshing' : shouldCommitRefresh(pull) ? 'Release to refresh' : 'Pull to refresh'}
          >
            <Loader2
              size={18}
              className={refreshing ? 'animate-spin' : undefined}
              style={refreshing ? undefined : { transform: `rotate(${progress * 180}deg)` }}
            />
          </div>
        </div>

        <div
          key={epoch}
          style={{
            transform: translate ? `translate3d(0, ${translate}px, 0)` : undefined,
            transition: dragging ? 'none' : 'transform 180ms ease',
          }}
        >
          {children}
        </div>
      </div>
    </MobileRefreshContext.Provider>
  )
}
