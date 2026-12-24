# Open Line Desktop

A tiny Windows tray app that delivers **Request Immediate Attention** nudges even
when the user isn't on the Open Line website — so a teammate can always reach them.

It sits in the system tray, polls `/api/desktop/poll` with a pairing token, and on
a nudge fires a native Windows notification plus a full-screen, strobing, beeping
alert window (mirrors the web widget's alert mode).

## Run in development

```bash
cd desktop
npm install
npm start
```

On first launch it opens a **Connect** window. Generate a pairing code in the web
app (**Settings → Desktop App → Generate pairing code**), paste it, and connect.

## Build the Windows installer

```bash
cd desktop
npm install
npm run dist          # produces dist/OpenLine-Setup-<version>.exe (NSIS)
```

Building the `.exe` must happen on Windows (or via the CI workflow
`.github/workflows/desktop.yml`, which runs on `windows-latest`). That workflow
also uploads the installer to Vercel Blob under `desktop/` so it's downloadable
from **Settings → Desktop App** in the web app (`/api/desktop/download`).

## How auth works

The app never stores a password. The user generates a **pairing token**
(`DesktopToken`) in Settings; the app sends it as `Authorization: Bearer <token>`.
Polling also heartbeats presence, so while the app is running the user shows as
"online" and nudges are delivered by the app instead of email/push.
