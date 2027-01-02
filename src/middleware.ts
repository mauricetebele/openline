/**
 * Next.js Edge Middleware — runs before every request.
 * Redirects unauthenticated users to /login.
 * Redirects already-authenticated users away from /login.
 *
 * NOTE: Firebase Admin SDK cannot run in the Edge runtime, so we do a lightweight
 * cookie-presence check here. Full token verification happens inside each API route
 * via getAuthUser() (Node.js runtime).
 */
import { NextRequest, NextResponse } from 'next/server'

const PUBLIC_PATHS = [
  '/login', '/api/auth/session', '/api/accounts/callback', '/api/cron/', '/api/admin/', '/api/debug-',
  // Nori result callback — the route does its own Bearer auth (NORI_RESULT_KEY).
  '/api/nori/result',
  // Nori chargeback sync — same Bearer auth (NORI_RESULT_KEY).
  '/api/nori/chargebacks',
  // Nori negative-feedback sync — same Bearer auth (NORI_RESULT_KEY).
  '/api/nori/feedback',
  // Nori label upload/status for retrieve_labels — same Bearer auth (NORI_RESULT_KEY).
  '/api/nori/labels',
  // Nori ASIN stock-probe results for probe_asin_stock — same Bearer auth.
  '/api/nori/asin-stock',
  // Nori GWS Bot rules lookup + run log (/api/nori/gws-bot, /api/nori/gws-bot/log) — same Bearer auth.
  '/api/nori/gws-bot',
  // Nori owner DM read/reply — same Bearer auth (NORI_RESULT_KEY).
  '/api/nori/chat',
  // Nori Renewed ASIN request read/update + UPC bank count — same Bearer auth.
  '/api/nori/renewed-asin-requests',
  '/api/nori/renewed-asin-upcs',
  // Nori MFN return-label download + Seller Central upload mark — same Bearer auth.
  '/api/nori/mfn-return-labels',
  // Maximus CS Beta ingest/draft/feedback — Bearer auth (MAXIMUS_CS_BETA_KEY).
  '/api/maximus/cs-beta',
  // Maximus 1:1 Team Chat DM with Murray — same Bearer auth (MAXIMUS_CS_BETA_KEY).
  '/api/maximus/chat',
  // eBay Marketplace Account Deletion/Closure challenge + notifications.
  // eBay calls this unauthenticated; the route verifies the challenge hash.
  '/api/ebay/account-deletion',
  // Desktop app distribution + updater — fetched by curl / the app with no web
  // session. install.sh is the one-line Mac installer; download serves the
  // public installer blob; version feeds the updater; poll does its own Bearer
  // (desktop-token) auth.
  '/api/desktop/install.sh',
  '/api/desktop/download',
  '/api/desktop/version',
  '/api/desktop/poll',
]

function isCsBetaAlertsPath(pathname: string): boolean {
  return pathname === '/cs-beta/alerts' || pathname.startsWith('/cs-beta/alerts/')
    || pathname === '/m/cs-beta/alerts' || pathname.startsWith('/m/cs-beta/alerts/')
    || pathname === '/api/cs-beta/alerts' || pathname.startsWith('/api/cs-beta/alerts/')
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl
  const session = req.cookies.get('__session')?.value
  const role = req.cookies.get('__role')?.value
  // All roles held (primary + secondary). Access is the UNION of what each role
  // permits. Falls back to the single `__role` for sessions minted before
  // multi-role existed.
  const roles = (req.cookies.get('__roles')?.value || role || '')
    .split(',').map(s => s.trim()).filter(Boolean)

  // Allow public paths and static files through
  if (
    PUBLIC_PATHS.some((p) => pathname.startsWith(p)) ||
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    pathname === '/manifest.json' ||
    pathname === '/manifest-removals.webmanifest' ||
    pathname === '/manifest-mobile.webmanifest' ||
    pathname === '/sw.js' ||
    pathname.startsWith('/workbox-') ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/logos/') ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/openline-device-agent.zip'
  ) {
    return NextResponse.next()
  }

  // Allow Bearer-authed API requests through (mobile app / API clients)
  if (!session && pathname.startsWith('/api/') && req.headers.get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.next()
  }

  // No session → redirect to login, preserving the full path + query so deep
  // links (e.g. /cs-beta?thread=<id>) survive authentication.
  if (!session) {
    const loginUrl = new URL('/login', req.url)
    loginUrl.searchParams.set('from', pathname + req.nextUrl.search)
    return NextResponse.redirect(loginUrl)
  }

  // Restricted (scoped) roles: each confines the user to its own area. A user
  // may hold several — access is the UNION of what any of them permits, so a
  // Resolution Provider who is ALSO a Marketplace CS agent reaches both areas.
  // (ADMIN / EMPLOYEE are "full internal" and handled further below.)
  const RESTRICTED: Record<string, { home: string; allow: (p: string) => boolean }> = {
    CLIENT: {
      home: '/client/inventory',
      allow: p => p.startsWith('/client') || p.startsWith('/api/client/') || p.startsWith('/api/auth/'),
    },
    VENDOR: {
      home: '/vendor/inventory',
      allow: p => p.startsWith('/vendor') || p.startsWith('/api/vendor/') || p.startsWith('/api/auth/') || p.startsWith('/api/oli/'),
    },
    RESOLUTION_PROVIDER: {
      home: '/cases',
      allow: p => p.startsWith('/cases') || p === '/api/cases' || p.startsWith('/api/cases/') || p.startsWith('/api/auth/'),
    },
    MARKETPLACE_CS: {
      home: '/cs-beta',
      allow: p => p === '/api/cases/upload' || p.startsWith('/api/auth/')
        || p.startsWith('/cs-beta') || p.startsWith('/api/cs-beta') || p.startsWith('/m/cs-beta'),
    },
    REVIEWER: {
      home: '/removal-cases',
      allow: p => p.startsWith('/removal-cases') || p.startsWith('/api/removal-cases') || p === '/api/cases/upload' || p.startsWith('/api/auth/'),
    },
  }

  // CS Beta alerts are ADMIN-only, including for Marketplace CS agents who can
  // otherwise use /cs-beta and escalate threads.
  if (isCsBetaAlertsPath(pathname) && !roles.includes('ADMIN')) {
    if (pathname.startsWith('/api/')) {
      return new NextResponse(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } })
    }
    return NextResponse.redirect(new URL(pathname.startsWith('/m/') ? '/m/cs-beta' : '/cs-beta', req.url))
  }

  // Renewed ASIN Requests + UPC bank are owner/admin tools.
  if (
    (pathname === '/renewed-asin-requests' || pathname.startsWith('/renewed-asin-requests/')
      || pathname === '/api/renewed-asin-requests' || pathname.startsWith('/api/renewed-asin-requests/')
      || pathname === '/api/blank-upcs' || pathname.startsWith('/api/blank-upcs/'))
    && !roles.includes('ADMIN')
  ) {
    if (pathname.startsWith('/api/')) {
      return new NextResponse(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } })
    }
    return NextResponse.redirect(new URL('/unshipped-orders', req.url))
  }

  const hasFullInternal = roles.includes('ADMIN') || roles.includes('EMPLOYEE')
  const heldRestricted = roles.filter(r => RESTRICTED[r])
  if (heldRestricted.length > 0 && !hasFullInternal) {
    if (heldRestricted.some(r => RESTRICTED[r].allow(pathname))) {
      return NextResponse.next()
    }
    // Land on the primary role's home (or the first restricted role's).
    const home = RESTRICTED[role ?? '']?.home ?? RESTRICTED[heldRestricted[0]].home
    return NextResponse.redirect(new URL(home, req.url))
  }

  // EMPLOYEE — full internal access EXCEPT the Reports section.
  if (role === 'EMPLOYEE') {
    const REPORTS = [
      '/profitability', '/backmarket-financials', '/sales-stats', '/m/sales-stats', '/return-rates', '/fba-sales-report',
      '/shipping-manifest', '/m/shipping-manifest', '/transactions', '/amazon-refunds', '/fedex-bill-audit', '/orphan-labels',
      '/label-print-history',
      '/api/profitability', '/api/backmarket-financials', '/api/sales-stats', '/api/return-rates',
      '/api/fba-sales-report', '/api/shipping-manifest', '/api/transactions', '/api/amazon-refunds',
      '/api/fedex-bill-audit', '/api/shipstation/orphan-labels', '/api/label-print-history',
    ]
    if (REPORTS.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
      if (pathname.startsWith('/api/')) {
        return new NextResponse(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } })
      }
      return NextResponse.redirect(new URL('/unshipped-orders', req.url))
    }
  }

  // Internal users cannot access /client/* or /vendor/* portal pages
  if (pathname.startsWith('/client')) {
    return NextResponse.redirect(new URL('/inventory', req.url))
  }
  if (pathname.startsWith('/vendor/')) {
    return NextResponse.redirect(new URL('/inventory', req.url))
  }

  // Already logged in and hitting /login → redirect to refunds
  if (pathname === '/login') {
    return NextResponse.redirect(new URL('/unshipped-orders', req.url))
  }

  return NextResponse.next()
}

export const config = {
  // Run on all routes except Next.js internals
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
