// Open Line desktop tray app — main process.
//
// Lives in the Windows tray and polls /api/desktop/poll with the user's pairing
// token. When a "Request Immediate Attention" nudge arrives it fires a native
// notification AND pops an impossible-to-miss, always-on-top red alert window
// (mirrors the web widget's alert mode) — so a teammate can reach the user even
// when they're not on the site at all.

const { app, Tray, Menu, BrowserWindow, Notification, shell, ipcMain, nativeImage, dialog, screen } = require('electron')
const path = require('path')
const fs = require('fs')

const APP_ID = 'us.openline.desktop'
const DEFAULT_APP_URL = 'https://openlinemobility.vercel.app'
const POLL_MS = 5000
const ICON = path.join(__dirname, '..', 'build', 'icon.png')

let tray = null
let pairWin = null
let alertWin = null
let chatWin = null
let chatRetries = 0
let toastWin = null
let toastTimer = null
let notifyTimer = null
let notifySince = new Date().toISOString()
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
function loadChat() {
  if (chatWin && !chatWin.isDestroyed()) chatWin.loadURL(`${baseUrl()}/chat`)
}
function showChatError(desc, url) {
  if (!chatWin || chatWin.isDestroyed()) return
  const search = `?msg=${encodeURIComponent(desc || 'Could not load')}&url=${encodeURIComponent(url || baseUrl())}`
  chatWin.loadFile(path.join(__dirname, '..', 'renderer', 'error.html'), { search })
  chatWin.show()
}
function openChat() {
  if (chatWin && !chatWin.isDestroyed()) { chatWin.show(); chatWin.focus(); return }
  chatWin = new BrowserWindow({
    width: 480, height: 780, minWidth: 360, minHeight: 480,
    title: 'Open Line Chat', icon: ICON, backgroundColor: '#ffffff',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), partition: 'persist:openline', contextIsolation: true, spellcheck: true },
  })
  chatWin.setMenuBarVisibility(false)
  loadChat()
  // Keep the app alive in the tray: hide on close unless the user is quitting.
  chatWin.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); chatWin.hide() } })
  chatWin.on('closed', () => { chatWin = null })
  // Never leave a blank/black void — show an actionable error page on load failure.
  chatWin.webContents.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3) return // -3 = user aborted (e.g. server redirect); ignore
    // Cold-start / transient network flake: auto-retry a couple of times before
    // showing the error screen.
    if (chatRetries < 3) {
      chatRetries++
      setTimeout(() => loadChat(), 1200)
      return
    }
    showChatError(desc, failedUrl)
  })
  chatWin.webContents.on('did-finish-load', () => { chatRetries = 0 })
  chatWin.webContents.on('render-process-gone', () => { loadChat() })
  // Same-origin + auth popups stay in-app; attachments / off-site links go to the browser.
  chatWin.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url)
      const base = new URL(baseUrl())
      const authHost = /(google\.com|firebaseapp\.com|gstatic\.com|openline)/i.test(u.host)
      if (u.origin === base.origin || authHost) return { action: 'allow' }
    } catch { /* */ }
    shell.openExternal(url)
    return { action: 'deny' }
  })
  if (alertWin) alertWin.close()
}

// ── Updater: download + run the latest installer from the server ──────────────
function compareVersions(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0)
  const pb = String(b).split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) > (pb[i] || 0)) return 1; if ((pa[i] || 0) < (pb[i] || 0)) return -1 }
  return 0
}
async function checkForUpdates(interactive) {
  const plat = process.platform === 'darwin' ? 'mac' : 'win'
  try {
    const res = await fetch(`${baseUrl()}/api/desktop/version?platform=${plat}`, { cache: 'no-store' })
    if (!res.ok) { if (interactive) dialog.showMessageBox({ message: 'Could not check for updates right now.' }); return }
    const d = await res.json()
    const latest = String(d.version || '')
    const current = app.getVersion()
    if (!latest || !d.url) { if (interactive) dialog.showMessageBox({ message: 'No update information available yet.' }); return }
    if (compareVersions(latest, current) <= 0) {
      if (interactive) dialog.showMessageBox({ message: `You're up to date (v${current}).` })
      return
    }
    const choice = await dialog.showMessageBox({
      type: 'info', buttons: ['Download & Install', 'Later'], defaultId: 0, cancelId: 1,
      title: 'Update available',
      message: `A new version of Open Line (v${latest}) is available.`,
      detail: `You have v${current}. Download and install it now? The app will close to finish installing.`,
    })
    if (choice.response !== 0) return
    await downloadAndRun(d.url, plat)
  } catch {
    if (interactive) dialog.showMessageBox({ message: 'Could not check for updates (are you offline?).' })
  }
}
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    require('child_process').execFile(cmd, args, { maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message)); else resolve(stdout)
    })
  })
}

// Seamless Mac update: mount the .dmg, replace the app in /Applications, clear
// quarantine, ad-hoc re-sign (so Gatekeeper trusts it — no "unidentified
// developer" wall), then relaunch. No reinstall, no warnings.
async function installMacUpdate(dmgPath) {
  const out = await run('hdiutil', ['attach', '-nobrowse', '-noautoopen', dmgPath])
  const mount = out.trim().split('\n').pop().split('\t').pop().trim() // /Volumes/Open Line Chat
  const src = path.join(mount, 'Open Line.app')
  const dest = '/Applications/Open Line.app'
  try {
    await run('rm', ['-rf', dest]).catch(() => {})
    await run('cp', ['-R', src, '/Applications/'])
  } finally {
    await run('hdiutil', ['detach', mount]).catch(() => {})
  }
  await run('xattr', ['-cr', dest]).catch(() => {})
  await run('codesign', ['--force', '--deep', '--sign', '-', dest]).catch(() => {})
  await run('open', [dest])
  app.isQuitting = true
  setTimeout(() => app.quit(), 800)
}

async function downloadAndRun(url, plat) {
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error('download failed')
    const buf = Buffer.from(await res.arrayBuffer())
    const ext = plat === 'mac' ? '.dmg' : '.exe'
    const file = path.join(app.getPath('temp'), `OpenLine-Update-${Date.now()}${ext}`)
    fs.writeFileSync(file, buf)
    if (plat === 'mac') {
      await installMacUpdate(file) // seamless: install + re-sign + relaunch
    } else {
      await shell.openPath(file) // Windows: runs the NSIS installer
      app.isQuitting = true
      setTimeout(() => app.quit(), 1500)
    }
  } catch {
    dialog.showMessageBox({ message: 'The update could not be installed automatically. You can reinstall from Settings → Desktop Chat App.' })
  }
}

function openApp() {
  shell.openExternal(baseUrl())
  if (alertWin) alertWin.close()
}

// ── Message toast notifications (Teams/Skype-style, bottom-right) ──────────────
function showToast(messages) {
  const latest = messages[messages.length - 1]
  const extra = messages.length - 1
  const search = `?sender=${encodeURIComponent(latest.senderName || 'New message')}&text=${encodeURIComponent(latest.preview || '')}&count=${extra}`
  const W = 360, H = 92, MARGIN = 16
  const { x: ax, y: ay, width, height } = screen.getPrimaryDisplay().workArea
  const px = ax + width - W - MARGIN
  const py = ay + height - H - MARGIN
  if (toastWin && !toastWin.isDestroyed()) {
    toastWin.setBounds({ x: px, y: py, width: W, height: H })
    toastWin.loadFile(path.join(__dirname, '..', 'renderer', 'toast.html'), { search })
  } else {
    toastWin = new BrowserWindow({
      width: W, height: H, x: px, y: py,
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
      resizable: false, movable: false, focusable: false, hasShadow: false, show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
    })
    toastWin.setAlwaysOnTop(true, 'screen-saver')
    toastWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    toastWin.loadFile(path.join(__dirname, '..', 'renderer', 'toast.html'), { search })
    toastWin.on('closed', () => { toastWin = null })
  }
  toastWin.showInactive()
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { if (toastWin && !toastWin.isDestroyed()) toastWin.hide() }, 6500)
}

// Poll the logged-in chat window's session for new incoming messages and toast
// them when the user isn't actively looking at the chat. Works while the window
// is hidden in the tray (the main-process timer is not throttled).
async function checkNotifications() {
  if (!chatWin || chatWin.isDestroyed()) return
  const activelyViewing = chatWin.isVisible() && chatWin.isFocused()
  try {
    const js = `(async()=>{try{const r=await fetch('/api/chat/notifications?since='+encodeURIComponent(${JSON.stringify(notifySince)}),{cache:'no-store'});if(!r.ok)return null;return await r.json();}catch(e){return null;}})()`
    const res = await chatWin.webContents.executeJavaScript(js, true)
    if (!res) return
    if (res.now) notifySince = res.now
    const msgs = Array.isArray(res.messages) ? res.messages : []
    if (msgs.length && !activelyViewing) showToast(msgs)
  } catch { /* page not logged in / on error screen */ }
}
function startNotifyPolling() {
  if (notifyTimer) clearInterval(notifyTimer)
  notifyTimer = setInterval(checkNotifications, 6000)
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
    { label: 'Reload Chat', click: () => { openChat(); loadChat() } },
    { label: 'Open in browser', click: () => openApp() },
    { label: 'Check for Updates…', click: () => checkForUpdates(true) },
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
// From the chat error page:
ipcMain.on('chat-reload', () => loadChat())
ipcMain.on('chat-open-external', () => shell.openExternal(baseUrl()))
ipcMain.handle('chat-set-url', (_e, url) => {
  const base = String(url || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(base)) return { ok: false }
  config = { ...config, appUrl: base }
  saveConfig(config)
  loadChat()
  return { ok: true }
})
ipcMain.on('check-updates', () => checkForUpdates(true))
ipcMain.on('toast-open', () => { if (toastWin && !toastWin.isDestroyed()) toastWin.hide(); openChat() })

// ── Lifecycle ────────────────────────────────────────────────────────────────
app.on('second-instance', () => openChat())
app.on('window-all-closed', (e) => { /* keep running in tray */ })

app.whenReady().then(() => {
  app.setAppUserModelId(APP_ID)
  config = loadConfig()
  createTray()
  openChat() // open the chat window on launch — this is a chat app first
  if (config.token) { startPolling() } else { setStatus('Not paired for nudges') }
  startNotifyPolling() // message toasts while the window is closed / in the tray
  // Silently check for a newer installer shortly after launch.
  setTimeout(() => checkForUpdates(false), 8000)
})

// Re-open the chat window when the dock icon is clicked (macOS).
app.on('activate', () => openChat())
