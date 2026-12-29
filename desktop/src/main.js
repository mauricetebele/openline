// Open Line desktop tray app — main process.
//
// Lives in the Windows tray and polls /api/desktop/poll with the user's pairing
// token. When a "Request Immediate Attention" nudge arrives it fires a native
// notification AND pops an impossible-to-miss, always-on-top red alert window
// (mirrors the web widget's alert mode) — so a teammate can reach the user even
// when they're not on the site at all.

const { app, Tray, Menu, BrowserWindow, Notification, shell, ipcMain, nativeImage } = require('electron')
const path = require('path')
const fs = require('fs')

const APP_ID = 'us.openline.desktop'
const DEFAULT_APP_URL = 'https://app.openline.us'
const POLL_MS = 5000
const ICON = path.join(__dirname, '..', 'build', 'icon.png')

let tray = null
let pairWin = null
let alertWin = null
let chatWin = null
let pollTimer = null
let unread = 0
const seen = new Set() // nudge ids already alerted this session

// ── Config (token + appUrl) persisted under userData ──────────────────────────
const CONFIG_PATH = () => path.join(app.getPath('userData'), 'config.json')
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH(), 'utf8')) } catch { return {} }
}
function saveConfig(cfg) {
  try { fs.writeFileSync(CONFIG_PATH(), JSON.stringify(cfg, null, 2)) } catch { /* */ }
}
let config = {}

// ── Single instance ───────────────────────────────────────────────────────────
if (!app.requestSingleInstanceLock()) { app.quit() }

// ── Windows ─────────────────────────────────────────────────────────────────
function openPairWindow() {
  if (pairWin) { pairWin.focus(); return }
  pairWin = new BrowserWindow({
    width: 440, height: 420, resizable: false, title: 'Connect Open Line',
    icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  })
  pairWin.setMenuBarVisibility(false)
  pairWin.loadFile(path.join(__dirname, '..', 'renderer', 'pair.html'))
  pairWin.on('closed', () => { pairWin = null })
}

function showAlert(fromName, count) {
  const search = `?from=${encodeURIComponent(fromName)}&count=${count}`
  if (alertWin) {
    alertWin.loadFile(path.join(__dirname, '..', 'renderer', 'alert.html'), { search })
    alertWin.show(); alertWin.focus(); alertWin.flashFrame(true)
    return
  }
  alertWin = new BrowserWindow({
    width: 520, height: 360, frame: false, alwaysOnTop: true, skipTaskbar: false,
    resizable: false, center: true, fullscreenable: false, icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  })
  alertWin.setAlwaysOnTop(true, 'screen-saver')
  alertWin.loadFile(path.join(__dirname, '..', 'renderer', 'alert.html'), { search })
  alertWin.once('ready-to-show', () => { alertWin.show(); alertWin.focus(); alertWin.flashFrame(true) })
  alertWin.on('closed', () => { alertWin = null })
}

// ── Nudge handling ────────────────────────────────────────────────────────────
function fireNudge(nudge, pendingCount) {
  // Native toast (has its own sound) + aggressive alert window.
  try {
    const n = new Notification({
      title: `🚨 ${nudge.fromName} needs you`,
      body: 'Requesting your immediate attention in Open Line chat.',
      icon: ICON, urgency: 'critical', timeoutType: 'never',
    })
    n.on('click', () => openChat())
    n.show()
  } catch { /* */ }
  showAlert(nudge.fromName, pendingCount)
}

function baseUrl() {
  return (config.appUrl || DEFAULT_APP_URL).replace(/\/+$/, '')
}

// Native, standalone chat window — loads the full-screen /chat app in its own
// persistent session so the user stays logged in across restarts. This is the
// standalone chat experience; the user doesn't need a browser on the site.
function openChat() {
  if (chatWin && !chatWin.isDestroyed()) { chatWin.show(); chatWin.focus(); return }
  chatWin = new BrowserWindow({
    width: 480, height: 780, minWidth: 360, minHeight: 480,
    title: 'Open Line Chat', icon: ICON, backgroundColor: '#111827',
    webPreferences: { partition: 'persist:openline', contextIsolation: true, spellcheck: true },
  })
  chatWin.setMenuBarVisibility(false)
  chatWin.loadURL(`${baseUrl()}/chat`)
  // Keep the app alive in the tray: hide on close unless the user is quitting.
  chatWin.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); chatWin.hide() } })
  chatWin.on('closed', () => { chatWin = null })
  // Attachments / off-site links open in the system browser; same-origin stays in-app.
  chatWin.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (new URL(url).origin !== new URL(baseUrl()).origin) { shell.openExternal(url); return { action: 'deny' } }
    } catch { /* */ }
    return { action: 'allow' }
  })
  if (alertWin) alertWin.close()
}

function openApp() {
  shell.openExternal(baseUrl())
  if (alertWin) alertWin.close()
}

// ── Polling ────────────────────────────────────────────────────────────────
async function poll() {
  if (!config.token) return
  const base = config.appUrl || DEFAULT_APP_URL
  try {
    const res = await fetch(`${base}/api/desktop/poll`, {
      headers: { Authorization: `Bearer ${config.token}` },
      cache: 'no-store',
    })
    if (res.status === 401) { setStatus('Not connected — re-pair in Settings'); return }
    if (!res.ok) return
    const data = await res.json()
    unread = data.unread || 0
    const nudges = Array.isArray(data.nudges) ? data.nudges : []
    // Newest-first from the server; fire any we haven't shown yet this session.
    const fresh = nudges.filter(n => !seen.has(n.id))
    if (fresh.length) {
      fresh.forEach(n => seen.add(n.id))
      // one alert window, newest sender on top, show total fresh count
      fireNudge(fresh[0], fresh.length)
    }
    setStatus(unread > 0 ? `${unread} unread message${unread === 1 ? '' : 's'}` : 'Connected')
    updateTray()
  } catch {
    setStatus('Offline — retrying…')
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer)
  poll()
  pollTimer = setInterval(poll, POLL_MS)
}

// ── Tray ──────────────────────────────────────────────────────────────────
let statusLabel = 'Starting…'
function setStatus(s) { statusLabel = s; updateTray() }

function updateTray() {
  if (!tray) return
  tray.setToolTip(`Open Line — ${statusLabel}`)
  const connected = !!config.token
  const menu = Menu.buildFromTemplate([
    { label: connected ? `● ${statusLabel}` : 'Not connected', enabled: false },
    { type: 'separator' },
    { label: 'Open Chat', click: () => openChat() },
    { label: 'Open in browser', click: () => openApp() },
    { label: connected ? 'Re-pair this computer…' : 'Connect this computer…', click: () => openPairWindow() },
    {
      label: 'Start on login',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (mi) => app.setLoginItemSettings({ openAtLogin: mi.checked }),
    },
    { type: 'separator' },
    { label: 'Quit Open Line', click: () => { app.isQuitting = true; app.quit() } },
  ])
  tray.setContextMenu(menu)
}

function createTray() {
  let img = nativeImage.createFromPath(ICON)
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 })
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img)
  tray.on('click', () => openChat())
  updateTray()
}

// ── IPC from pairing window ──────────────────────────────────────────────────
ipcMain.handle('pair', async (_e, { token, appUrl }) => {
  const base = (appUrl || DEFAULT_APP_URL).replace(/\/+$/, '')
  try {
    const res = await fetch(`${base}/api/desktop/poll`, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) return { ok: false, error: res.status === 401 ? 'That pairing code is invalid or expired.' : `Server error (${res.status}).` }
  } catch {
    return { ok: false, error: 'Could not reach the server. Check the address and your internet.' }
  }
  config = { ...config, token: token.trim(), appUrl: base }
  saveConfig(config)
  if (pairWin) pairWin.close()
  startPolling()
  setStatus('Connected')
  return { ok: true }
})
ipcMain.handle('getDefaultUrl', () => config.appUrl || DEFAULT_APP_URL)
ipcMain.on('alert-open', () => openChat())
ipcMain.on('alert-dismiss', () => { if (alertWin) alertWin.close() })

// ── Lifecycle ────────────────────────────────────────────────────────────────
app.on('second-instance', () => openChat())
app.on('window-all-closed', (e) => { /* keep running in tray */ })

app.whenReady().then(() => {
  app.setAppUserModelId(APP_ID)
  config = loadConfig()
  createTray()
  openChat() // open the chat window on launch — this is a chat app first
  if (config.token) { startPolling() } else { setStatus('Not paired for nudges') }
})

// Re-open the chat window when the dock icon is clicked (macOS).
app.on('activate', () => openChat())
