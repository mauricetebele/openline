# Open Line Diagnostics — iPhone test app

The on-device app the station auto-installs to run **interactive hardware tests**
(the ones a USB scan can't do). It runs the tests, then POSTs results to
`/api/devices/functional-results`, which merges them with the USB battery/identity
scan + SICKW into one device report.

> This is a **scaffold** — a real Xcode project you build and **enterprise-sign**
> on your Mac. It can't be compiled or signed from the web repo. The harness,
> result model, uploader, and several representative tests are here; extend the
> test list in `Tests.swift`.

## How it fits the station flow
1. Device plugged in → Python agent (`agent/openline_device_agent.py`,
   `autoProvision: true`) installs a Wi-Fi profile, runs `cfgutil prepare`
   (skip Setup Assistant → home screen), installs this app's IPA, and launches it.
2. App runs the test battery, collects pass/fail per test.
3. App uploads results (see contract below).
4. Agent (or a follow-up `cfgutil`) uninstalls the app.

## Hard requirements (your side)
- **Apple Developer *Enterprise* Program** membership + an in-house distribution
  cert — App Store/ad-hoc can't install on arbitrary customer devices.
- Devices **supervised** via Apple Configurator (you already use `cfgutil prepare`).
- To auto-*launch* over USB: Developer Mode + mounted Developer Disk Image; if not
  available the app just waits on the home screen for a tap.
- Deep reads (battery cycle count, IMEI, activation lock) are **not** available to
  a third-party iOS app — those stay on the USB scan + SICKW path.

## Config delivery (siteUrl + token)
The app reads a **managed app configuration** (pushed by `cfgutil`/MDM) from
`UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed")`:
```json
{ "siteUrl": "https://<your-app>", "agentToken": "<DeviceAgentToken>" }
```
Fallback: a build-time `Config.plist`. See `TestRunner.swift`.

## Results contract (POST /api/devices/functional-results)
`Authorization: Bearer <agentToken>`
```json
{
  "udid": "...", "serialNumber": "...", "imei": "...",
  "platform": "ios", "appVersion": "1.0.0",
  "results": [
    { "key": "display", "label": "Display / dead pixels", "status": "pass" },
    { "key": "multitouch", "label": "Multi-touch", "status": "pass" },
    { "key": "speaker", "label": "Speaker", "status": "fail", "detail": "no output" }
  ]
}
```
`status` ∈ `pass | fail | skip`. The server computes pass/fail counts + overall
status and links to the inventory unit by IMEI/serial.

## Test modules (extend in Tests.swift)
Implemented as scaffolds: display dead-pixel sweep, multi-touch grid, vibration/
haptics, speaker tone, Face ID/Touch ID availability.
To add (standard iOS APIs): front/rear camera + flash (AVCaptureSession),
microphone level (AVAudioRecorder), proximity sensor, accelerometer/gyro/compass
(CoreMotion), volume buttons, Wi-Fi/network reachability, GPS (CoreLocation),
screen brightness/true-tone, 3D touch/haptics.
