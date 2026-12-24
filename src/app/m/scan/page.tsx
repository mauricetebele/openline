'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  Camera, ChevronLeft, Copy, List, Loader2, ScanLine, Search, Trash2, X,
} from 'lucide-react'
import { normalizeScan } from '@/lib/normalize-scan'
import SerialHistoryPanel, {
  type LookupSerial, type PartialMatch,
} from './SerialHistoryPanel'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'

type Mode = 'history' | 'list'

interface ListItem {
  id: string
  scanned: string
  serialNumber: string
  sku: string | null
  status: string | null
  found: boolean
  duplicate: boolean
}

const LIST_KEY = 'openline-scan-list'

function beep() {
  try {
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = 880
    gain.gain.value = 0.05
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.08)
    osc.onended = () => { void ctx.close() }
  } catch { /* iPhone may block audio until a later gesture */ }
}

async function lookupSerial(sn: string): Promise<
  | { kind: 'found'; serial: LookupSerial }
  | { kind: 'matches'; matches: PartialMatch[] }
  | { kind: 'missing'; error: string }
> {
  const res = await fetch(`/api/serials/lookup?sn=${encodeURIComponent(sn)}`)
  const data = await res.json().catch(() => ({}))
  if (res.status === 404) return { kind: 'missing', error: data.error ?? `No serial matching "${sn}"` }
  if (!res.ok) return { kind: 'missing', error: data.error ?? 'Lookup failed' }
  if (Array.isArray(data.matches)) return { kind: 'matches', matches: data.matches }
  return { kind: 'found', serial: data as LookupSerial }
}

export default function MobileScanPage() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const controlsRef = useRef<{ stop: () => void } | null>(null)
  const liveCodeRef = useRef('')
  const lastSeenRef = useRef(0)
  const committingRef = useRef(false)
  const listRef = useRef<ListItem[]>([])
  const resultsRef = useRef<HTMLDivElement>(null)

  const [mode, setMode] = useState<Mode>('history')
  const [cameraState, setCameraState] = useState<'starting' | 'live' | 'blocked' | 'error'>('starting')
  const [cameraError, setCameraError] = useState('')
  const [liveCode, setLiveCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState('')

  const [historySerial, setHistorySerial] = useState<LookupSerial | null>(null)
  const [historyMatches, setHistoryMatches] = useState<PartialMatch[]>([])
  const [historyError, setHistoryError] = useState('')
  const [lastHistoryScan, setLastHistoryScan] = useState('')

  const [list, setList] = useState<ListItem[]>([])

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(LIST_KEY)
      if (raw) setList(JSON.parse(raw) as ListItem[])
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    listRef.current = list
    try { sessionStorage.setItem(LIST_KEY, JSON.stringify(list)) } catch { /* ignore */ }
  }, [list])

  const stopCamera = useCallback(() => {
    controlsRef.current?.stop()
    controlsRef.current = null
    const video = videoRef.current
    const stream = video?.srcObject
    if (stream instanceof MediaStream) {
      for (const track of stream.getTracks()) track.stop()
    }
    if (video) video.srcObject = null
  }, [])

  const startCamera = useCallback(async () => {
    const video = videoRef.current
    if (!video) return
    stopCamera()
    setCameraState('starting')
    setCameraError('')
    liveCodeRef.current = ''
    setLiveCode('')

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('error')
      setCameraError('This browser cannot open the camera.')
      return
    }

    try {
      const { BrowserMultiFormatReader } = await import('@zxing/browser')
      const reader = new BrowserMultiFormatReader(undefined, {
        delayBetweenScanAttempts: 120,
        delayBetweenScanSuccess: 120,
      })
      const controls = await reader.decodeFromConstraints(
        {
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        },
        video,
        (result) => {
          if (!result) return
          const text = normalizeScan(result.getText())
          if (!text) return
          lastSeenRef.current = Date.now()
          if (liveCodeRef.current !== text) {
            liveCodeRef.current = text
            setLiveCode(text)
          }
        },
      )
      controlsRef.current = controls
      video.setAttribute('playsinline', 'true')
      video.muted = true
      setCameraState('live')
    } catch (err) {
      const name = err instanceof DOMException ? err.name : ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraState('blocked')
        setCameraError('Camera permission was denied. Allow camera access for this site, then tap Start camera.')
      } else {
        setCameraState('error')
        setCameraError(err instanceof Error ? err.message : 'Could not start the camera.')
      }
    }
  }, [stopCamera])

  useEffect(() => {
    void startCamera()
    return () => stopCamera()
  }, [startCamera, stopCamera])

  // Drop a stale reading once the code leaves the viewfinder, so Scan cannot
  // commit a barcode that is no longer in frame.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (liveCodeRef.current && Date.now() - lastSeenRef.current > 700) {
        liveCodeRef.current = ''
        setLiveCode('')
      }
    }, 200)
    return () => window.clearInterval(id)
  }, [])

  const applyHistory = useCallback(async (code: string) => {
    setBusy(true)
    setHistoryError('')
    setHistoryMatches([])
    setLastHistoryScan(code)
    try {
      const result = await lookupSerial(code)
      if (result.kind === 'found') {
        setHistorySerial(result.serial)
      } else if (result.kind === 'matches') {
        setHistorySerial(null)
        setHistoryMatches(result.matches)
      } else {
        setHistorySerial(null)
        setHistoryError(result.error)
      }
    } catch {
      setHistorySerial(null)
      setHistoryError('Network error — please try again')
    } finally {
      setBusy(false)
    }
  }, [])

  useRegisterMobileRefresh(async () => {
    if (mode === 'history' && lastHistoryScan) await applyHistory(lastHistoryScan)
  })

  const applyList = useCallback(async (code: string) => {
    const already = listRef.current.some(item => item.scanned.toLowerCase() === code.toLowerCase()
      || item.serialNumber.toLowerCase() === code.toLowerCase())
    const id = `${Date.now()}-${code}`
    setList(prev => [{
      id,
      scanned: code,
      serialNumber: code,
      sku: null,
      status: null,
      found: false,
      duplicate: already,
    }, ...prev])
    setBusy(true)
    try {
      const result = await lookupSerial(code)
      if (result.kind === 'found') {
        setList(prev => prev.map(item => item.id === id ? {
          ...item,
          serialNumber: result.serial.serialNumber,
          sku: result.serial.product.sku,
          status: result.serial.repairLock ? 'At Repair Vendor' : result.serial.status,
          found: true,
        } : item))
      } else if (result.kind === 'matches' && result.matches.length === 1) {
        const match = result.matches[0]
        setList(prev => prev.map(item => item.id === id ? {
          ...item,
          serialNumber: match.serialNumber,
          sku: match.product.sku,
          status: match.status,
          found: true,
        } : item))
      }
    } catch { /* keep the captured code even if lookup fails */ }
    finally { setBusy(false) }
  }, [])

  const commitScan = useCallback(async (raw: string) => {
    const code = normalizeScan(raw)
    if (!code) {
      toast.error('No code in the viewfinder')
      return
    }
    if (committingRef.current) return
    committingRef.current = true
    beep()
    try {
      if (mode === 'history') await applyHistory(code)
      else await applyList(code)
      requestAnimationFrame(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    } finally {
      committingRef.current = false
    }
  }, [applyHistory, applyList, mode])

  function confirmViewfinder() {
    void commitScan(liveCodeRef.current)
  }

  async function copyList() {
    if (list.length === 0) return
    const text = list.map(item => item.serialNumber).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`Copied ${list.length} serial${list.length === 1 ? '' : 's'}`)
    } catch {
      toast.error('Could not copy the list')
    }
  }

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+16px)]">
      <header className="bg-amazon-blue text-white px-3 pt-[calc(env(safe-area-inset-top)+12px)] pb-3 flex items-center gap-2">
        <Link href="/m" className="w-10 h-10 rounded-lg flex items-center justify-center active:bg-white/10" aria-label="Back to mobile home">
          <ChevronLeft size={22} />
        </Link>
        <div className="min-w-0">
          <h1 className="text-lg font-bold leading-tight">SCAN</h1>
          <p className="text-xs text-white/70">Point the camera, then tap Scan</p>
        </div>
      </header>

      <div className="p-3 space-y-3">
        <div className="grid grid-cols-2 gap-2 bg-white rounded-2xl p-1 shadow-sm">
          <button
            type="button"
            onClick={() => setMode('history')}
            className={`h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-1.5 ${mode === 'history' ? 'bg-amazon-blue text-white' : 'text-gray-600'}`}
          >
            <Search size={16} /> History
          </button>
          <button
            type="button"
            onClick={() => setMode('list')}
            className={`h-11 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-1.5 ${mode === 'list' ? 'bg-amazon-blue text-white' : 'text-gray-600'}`}
          >
            <List size={16} /> List
            {list.length > 0 && (
              <span className={`ml-0.5 min-w-[1.25rem] h-5 px-1 rounded-full text-[11px] ${mode === 'list' ? 'bg-white/20' : 'bg-gray-100'}`}>
                {list.length}
              </span>
            )}
          </button>
        </div>

        <div className="relative overflow-hidden rounded-2xl bg-black aspect-[3/4] max-h-[52dvh]">
          <video
            ref={videoRef}
            className="absolute inset-0 w-full h-full object-cover"
            playsInline
            muted
            autoPlay
          />
          <div className="absolute inset-0 pointer-events-none">
            <div className="absolute inset-x-8 top-[22%] bottom-[22%] rounded-xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]" />
          </div>
          {cameraState !== 'live' && (
            <div className="absolute inset-0 bg-black/70 text-white flex flex-col items-center justify-center gap-3 px-6 text-center">
              {cameraState === 'starting' ? (
                <>
                  <Loader2 size={28} className="animate-spin" />
                  <p className="text-sm">Starting camera…</p>
                </>
              ) : (
                <>
                  <Camera size={28} />
                  <p className="text-sm">{cameraError || 'Camera is not running.'}</p>
                  <button
                    type="button"
                    onClick={() => void startCamera()}
                    className="h-11 px-4 rounded-xl bg-white text-gray-900 text-sm font-semibold"
                  >
                    Start camera
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className={`rounded-xl px-3 py-2 text-center ${liveCode ? 'bg-emerald-50 border border-emerald-200' : 'bg-white border border-gray-200'}`}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">In viewfinder</p>
          <p className={`font-mono text-sm font-bold break-all ${liveCode ? 'text-emerald-800' : 'text-gray-400'}`}>
            {liveCode || 'No code detected'}
          </p>
        </div>

        <button
          type="button"
          onClick={confirmViewfinder}
          disabled={busy}
          className="w-full h-14 rounded-2xl bg-amazon-blue text-white text-lg font-bold inline-flex items-center justify-center gap-2 active:bg-blue-700 disabled:opacity-60"
        >
          {busy ? <Loader2 size={22} className="animate-spin" /> : <ScanLine size={22} />}
          Scan
        </button>
        <p className="text-[12px] text-gray-500 text-center -mt-1">
          Scan confirms the code currently in the viewfinder. A code is kept only after you tap Scan.
        </p>

        <form
          className="flex gap-2"
          onSubmit={e => {
            e.preventDefault()
            const code = normalizeScan(manual)
            if (!code) return
            setManual('')
            void commitScan(code)
          }}
        >
          <input
            value={manual}
            onChange={e => setManual(e.target.value)}
            placeholder="Or type a serial"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="flex-1 h-11 rounded-xl border border-gray-300 bg-white px-3 text-sm font-mono"
          />
          <button type="submit" className="h-11 px-4 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-700">
            Look up
          </button>
        </form>

        <div ref={resultsRef}>
        {mode === 'history' && (
          <div className="space-y-3">
            {lastHistoryScan && (
              <p className="text-xs text-gray-500 px-0.5">
                Last scan: <span className="font-mono font-semibold text-gray-800">{lastHistoryScan}</span>
              </p>
            )}
            {historyError && (
              <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-3 py-2 text-sm">{historyError}</div>
            )}
            {historyMatches.length > 0 && (
              <div className="bg-white rounded-2xl shadow-sm divide-y divide-gray-100">
                <p className="px-3 py-2 text-xs font-semibold text-gray-500">Several serials match. Pick one:</p>
                {historyMatches.map(match => (
                  <button
                    key={match.id}
                    type="button"
                    onClick={() => void applyHistory(match.serialNumber)}
                    className="w-full text-left px-3 py-3 active:bg-gray-50"
                  >
                    <p className="font-mono text-sm font-semibold text-gray-900">{match.serialNumber}</p>
                    <p className="text-xs text-gray-500">{match.product.sku} · {match.location.warehouse.name} / {match.location.name}</p>
                  </button>
                ))}
              </div>
            )}
            {historySerial && <SerialHistoryPanel serial={historySerial} />}
          </div>
        )}

        {mode === 'list' && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold text-gray-800">{list.length} serial{list.length === 1 ? '' : 's'}</p>
              <button
                type="button"
                onClick={() => void copyList()}
                disabled={list.length === 0}
                className="ml-auto h-9 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold text-gray-700 inline-flex items-center gap-1 disabled:opacity-40"
              >
                <Copy size={13} /> Copy
              </button>
              <button
                type="button"
                onClick={() => setList([])}
                disabled={list.length === 0}
                className="h-9 px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold text-gray-700 inline-flex items-center gap-1 disabled:opacity-40"
              >
                <Trash2 size={13} /> Clear
              </button>
            </div>
            {list.length === 0 ? (
              <p className="text-sm text-gray-400 bg-white rounded-2xl px-3 py-6 text-center shadow-sm">
                Scan serials one after another. Each Scan tap adds the code in the viewfinder to this list.
              </p>
            ) : (
              <ul className="bg-white rounded-2xl shadow-sm divide-y divide-gray-100 overflow-hidden">
                {list.map((item, index) => (
                  <li key={item.id} className="flex items-start gap-2 px-3 py-3">
                    <span className="w-6 text-xs text-gray-400 pt-0.5">{list.length - index}</span>
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-sm font-semibold text-gray-900 break-all">{item.serialNumber}</p>
                      <p className="text-[12px] text-gray-500">
                        {item.found
                          ? `${item.sku ?? '—'} · ${item.status === 'IN_STOCK' ? 'In Stock' : item.status === 'OUT_OF_STOCK' ? 'Out of Stock' : item.status}`
                          : 'Not found in serial search'}
                        {item.duplicate ? ' · already in list' : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setList(prev => prev.filter(row => row.id !== item.id))}
                      className="w-8 h-8 rounded-lg text-gray-400 flex items-center justify-center active:bg-gray-100"
                      aria-label={`Remove ${item.serialNumber}`}
                    >
                      <X size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        </div>
      </div>
    </div>
  )
}
