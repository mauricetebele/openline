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
  // Nori label upload/status for retrieve_labels — same Bearer auth (NORI_RESULT_KEY).
  '/api/nori/labels',
  // Nori ASIN stock-probe results for probe_asin_stock — same Bearer auth.
  '/api/nori/asin-stock',
  // Maximus CS Beta ingest/draft/feedback — Bearer auth (MAXIMUS_CS_BETA_KEY).
  '/api/maximus/cs-beta',
]

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl
  const session = req.cookies.get('__session')?.value
  const role = req.cookies.get('__role')?.value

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
  // links (e.g. /customer-service?case=<id>) survive authentication.
  if (!session) {
    const loginUrl = new URL('/login', req.url)
    loginUrl.searchParams.set('from', pathname + req.nextUrl.search)
    return NextResponse.redirect(loginUrl)
  }

  // CLIENT role routing
  if (role === 'CLIENT') {
    // Allow client API and client pages
    if (pathname.startsWith('/client') || pathname.startsWith('/api/client/') || pathname.startsWith('/api/auth/')) {
      return NextResponse.next()
    }
    // Redirect CLIENT hitting /login or any internal page to client portal
    return NextResponse.redirect(new URL('/client/inventory', req.url))
  }

  // VENDOR role routing
  if (role === 'VENDOR') {
    if (pathname.startsWith('/vendor') || pathname.startsWith('/api/vendor/') || pathname.startsWith('/api/auth/')
        || pathname.startsWith('/api/oli/')) {
      return NextResponse.next()
    }
    return NextResponse.redirect(new URL('/vendor/inventory', req.url))
  }

  // RESOLUTION_PROVIDER role routing
  if (role === 'RESOLUTION_PROVIDER') {
    if (pathname.startsWith('/cases') || pathname === '/api/cases' || pathname.startsWith('/api/cases/') || pathname.startsWith('/api/auth/')) {
      return NextResponse.next()
    }
    return NextResponse.redirect(new URL('/cases', req.url))
  }

  // MARKETPLACE_CS role — restricted to the Customer Service Case Manager only
  if (role === 'MARKETPLACE_CS') {
    if (
      pathname.startsWith('/customer-service') ||
      pathname.startsWith('/api/cs-cases') ||
      pathname === '/api/cases/upload' ||
      pathname.startsWith('/api/auth/')
    ) {
      return NextResponse.next()
    }
    return NextResponse.redirect(new URL('/customer-service', req.url))
  }

  // REVIEWER role — restricted to the Removal Cases feature only
  if (role === 'REVIEWER') {
    if (
      pathname.startsWith('/removal-cases') ||
      pathname.startsWith('/api/removal-cases') ||
      pathname === '/api/cases/upload' ||
      pathname.startsWith('/api/auth/')
    ) {
      return NextResponse.next()
    }
    return NextResponse.redirect(new URL('/removal-cases', req.url))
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
