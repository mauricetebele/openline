/**
 * GET /api/desktop/install.sh
 * A one-line macOS installer. Because the app is fetched with curl (not a
 * browser), the download is NOT quarantined — so Gatekeeper's "unidentified
 * developer / malware" block never triggers, with no Apple Developer account.
 *
 * Users run:  curl -fsSL <app>/api/desktop/install.sh | bash
 */
import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const base = (process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin).replace(/\/+$/, '')
  const dmgUrl = `${base}/api/desktop/download?platform=mac`

  const script = `#!/bin/bash
# Open Line Chat — macOS installer (no App Store, no Developer account needed).
set -e
APP="Open Line.app"
DMG_URL="${dmgUrl}"

echo "Downloading Open Line Chat…"
TMP="$(mktemp -d)"
curl -fL "$DMG_URL" -o "$TMP/OpenLine.dmg"

echo "Installing to /Applications…"
MP="$(hdiutil attach -nobrowse -noautoopen "$TMP/OpenLine.dmg" | tail -n1 | cut -f3)"
rm -rf "/Applications/$APP"
cp -R "$MP/$APP" "/Applications/"
hdiutil detach "$MP" >/dev/null || true
rm -rf "$TMP"

# Strip any quarantine flag just in case, then launch.
xattr -dr com.apple.quarantine "/Applications/$APP" 2>/dev/null || true
open "/Applications/$APP"
echo ""
echo "✅ Open Line Chat is installed in your Applications folder and running."
`
  return new NextResponse(script, {
    headers: {
      'Content-Type': 'text/x-shellscript; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
