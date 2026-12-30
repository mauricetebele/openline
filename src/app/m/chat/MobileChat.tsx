'use client'
/**
 * Mobile Team Chat (/m/chat) — a phone-first port of the desktop ChatWidget.
 * Full-screen roster → conversation flow, file sending, searchable history,
 * jump-to-date, "Request Immediate Attention" (send + receive), and Web Push
 * enrollment so nudges still arrive when the app is backgrounded. Reuses the
 * same /api/chat/* endpoints; auth is the session cookie.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { clsx } from 'clsx'
import {
  MessageSquare, Search, CalendarDays, Paperclip, Send, Zap, ChevronLeft, Circle, Loader2, BellRing, ArrowLeft, Users, Plus, Check, Pencil, Trash2, Reply, X,
} from 'lucide-react'
import { currentPushState, enablePush, type PushState } from '@/lib/push-client'
import { ChatMessageBody } from '@/components/ChatMessageBody'
import { ChatMessageReactions } from '@/components/ChatMessageReactions'
import { applyOptimisticReaction, type ChatReactionEmoji, type ChatReactionSummary } from '@/lib/chat-reactions'
import { postChatVisibility } from '@/lib/chat-visibility-client'

interface RosterUser { id: string; name: string; email: string; online: boolean; lastSeenAt: string | null; unread: number; nudgeAt: string | null }
interface GroupRow { id: string; title: string; members: { id: string; name: string }[]; lastMessageAt: string | null; unread: number }
interface ChatReplyPreview { id: string; senderName: string; snippet: string; deleted: boolean }
interface ChatMsg { id: string; senderId: string; senderName: string; mine: boolean; kind: string; body: string | null; fileName: string | null; fileUrl: string | null; fileSize: number | null; fileMimeType: string | null; readAt: string | null; createdAt: string; editedAt?: string | null; deleted?: boolean; replyTo?: ChatReplyPreview | null; reactions?: ChatReactionSummary[] }

const EDIT_WINDOW_MS = 3 * 60 * 60 * 1000
function withinEditWindow(createdAt: string) { return Date.now() - new Date(createdAt).getTime() < EDIT_WINDOW_MS }
function replySnippet(m: ChatMsg): string { return m.deleted ? 'Unsent message' : (m.body ?? (m.fileName ? `📎 ${m.fileName}` : '')).slice(0, 140) }

const GROUP_PREFIX = 'g:'
const isGroupKey = (k: string) => k.startsWith(GROUP_PREFIX)
const groupIdOf = (k: string) => k.slice(GROUP_PREFIX.length)

const fmtTime = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmtSize = (n: number) => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`

function beep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new Ctx()
    for (let i = 0; i < 3; i++) {
      const osc = ctx.createOscillator(); const gain = ctx.createGain()
      osc.connect(gain); gain.connect(ctx.destination)
      osc.type = 'square'; osc.frequency.value = 880
      const t = ctx.currentTime + i * 0.35
      gain.gain.setValueAtTime(0.0001, t); gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28)
      osc.start(t); osc.stop(t + 0.3)
    }
    setTimeout(() => ctx.close().catch(() => {}), 1500)
  } catch { /* */ }
}

export default function MobileChat({ backHref = '/m', wide = false }: { backHref?: string; wide?: boolean } = {}) {
  const [roster, setRoster] = useState<RosterUser[]>([])
  const [groups, setGroups] = useState<GroupRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [groupPick, setGroupPick] = useState<Set<string>>(new Set())
  const [savingGroup, setSavingGroup] = useState(false)
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [replyTarget, setReplyTarget] = useState<{ id: string; senderName: string; snippet: string } | null>(null)
  const [actionsFor, setActionsFor] = useState<string | null>(null)   // tap-revealed message actions (mobile)
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [loadingMsgs, setLoadingMsgs] = useState(false)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [search, setSearch] = useState('')
  const [viewMode, setViewMode] = useState<'latest' | 'search' | 'date'>('latest')
  const [alertQueue, setAlertQueue] = useState<{ fromId: string; fromName: string; at: string }[]>([])
  const [nudgeSent, setNudgeSent] = useState(false)
  const [pushState, setPushState] = useState<PushState | 'unknown'>('unknown')

  const scrollRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true) // only auto-scroll when already at the bottom
  const fileRef = useRef<HTMLInputElement>(null)
  const alertedNudges = useRef<Map<string, string>>(new Map())
  const activeIdRef = useRef<string | null>(null); activeIdRef.current = activeId
  const viewModeRef = useRef(viewMode); viewModeRef.current = viewMode
  const meIdRef = useRef<string | null>(null)
  const myNameRef = useRef('You')
  const pendingReactions = useRef<Set<string>>(new Set())
  const conversationIdRef = useRef<string | null>(null)
  conversationIdRef.current = conversationId

  const alert = alertQueue[0] ?? null
  const activeUser = activeId && !isGroupKey(activeId) ? (roster.find(u => u.id === activeId) ?? null) : null
  const activeGroup = activeId && isGroupKey(activeId) ? (groups.find(g => g.id === groupIdOf(activeId)) ?? null) : null
  const totalUnread = roster.reduce((s, u) => s + u.unread, 0) + groups.reduce((s, g) => s + g.unread, 0)

  const maybeAlert = useCallback((fromId: string, fromName: string, at: string) => {
    if (fromId === meIdRef.current) return
    if (alertedNudges.current.get(fromId) === at) return
    alertedNudges.current.set(fromId, at)
    setAlertQueue(q => (q.some(a => a.fromId === fromId && a.at === at) ? q : [...q, { fromId, fromName, at }]))
    beep()
    try { navigator.vibrate?.([200, 100, 200, 100, 400]) } catch { /* */ }
  }, [])

  const pollRoster = useCallback(async () => {
    try {
      const r = await fetch('/api/chat/users', { cache: 'no-store' })
      if (!r.ok) return
      const d = await r.json() as { users: RosterUser[]; groups?: GroupRow[]; me?: { id: string }; nudges?: { fromId: string; fromName: string; at: string }[]; nudge: { fromId: string; fromName: string; at: string } | null }
      if (d.me?.id) meIdRef.current = d.me.id
      setRoster(d.users); setGroups(d.groups ?? [])
      const nudges = d.nudges ?? (d.nudge ? [d.nudge] : [])
      for (const n of nudges) maybeAlert(n.fromId, n.fromName, n.at)
    } catch { /* */ }
  }, [maybeAlert])

  useEffect(() => {
    pollRoster()
    const id = window.setInterval(pollRoster, 4000)
    const onVisible = () => { if (document.visibilityState === 'visible') pollRoster() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible) }
  }, [pollRoster])

  useEffect(() => {
    const s = currentPushState()
    setPushState(s)
    if (s === 'enabled') enablePush().then(setPushState).catch(() => {})
  }, [])

  // Dedicated /m/chat page: report open/visible so chat pushes can be suppressed.
  useEffect(() => {
    const notify = () => {
      const chatOpen = document.visibilityState === 'visible'
      postChatVisibility(chatOpen, chatOpen ? conversationIdRef.current : null)
    }
    notify()
    document.addEventListener('visibilitychange', notify)
    navigator.serviceWorker?.addEventListener('controllerchange', notify)
    return () => {
      document.removeEventListener('visibilitychange', notify)
      navigator.serviceWorker?.removeEventListener('controllerchange', notify)
      postChatVisibility(false, null)
    }
  }, [conversationId])

  const loadConversation = useCallback(async (key: string, opts?: { around?: string; q?: string; silent?: boolean }) => {
    if (!opts?.silent) setLoadingMsgs(true)
    const group = isGroupKey(key)
    const target: Record<string, string> = group ? { conversationId: groupIdOf(key) } : { withUserId: key }
    try {
      const p = new URLSearchParams(target)
      if (opts?.q) p.set('q', opts.q)
      if (opts?.around) p.set('around', opts.around)
      const r = await fetch(`/api/chat/messages?${p}`, { cache: 'no-store' })
      if (r.ok) {
        const d = await r.json() as { messages: ChatMsg[]; conversationId?: string }
        if (d.conversationId) setConversationId(d.conversationId)
        const mine = d.messages.find(m => m.mine)
        if (mine?.senderName) myNameRef.current = mine.senderName
        setMessages(prev => d.messages.map(m => {
          if (!pendingReactions.current.has(m.id)) return { ...m, reactions: m.reactions ?? [] }
          const local = prev.find(p => p.id === m.id)
          return { ...m, reactions: local?.reactions ?? m.reactions ?? [] }
        }))
        if (!opts?.q && !opts?.around) {
          if (!group) {
            const peerNudge = [...d.messages].reverse().find(m => m.kind === 'NUDGE' && !m.mine && m.readAt === null)
            if (peerNudge) maybeAlert(peerNudge.senderId, peerNudge.senderName, peerNudge.createdAt)
          }
          fetch('/api/chat/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) }).then(() => pollRoster()).catch(() => {})
        }
      }
    } finally { if (!opts?.silent) setLoadingMsgs(false) }
  }, [pollRoster, maybeAlert])

  function openConversation(key: string) {
    nearBottomRef.current = true
    setActiveId(key); setSearch(''); setViewMode('latest'); setMessages([])
    setConversationId(isGroupKey(key) ? groupIdOf(key) : null)
    loadConversation(key)
    setAlertQueue(q => q.filter(a => a.fromId !== key))
  }

  async function createGroup() {
    const members = Array.from(groupPick)
    if (members.length < 1 || savingGroup) return
    setSavingGroup(true)
    try {
      const r = await fetch('/api/chat/groups', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: groupName.trim(), memberIds: members }),
      })
      if (r.ok) {
        const d = await r.json() as { conversationId: string }
        setCreating(false); setGroupName(''); setGroupPick(new Set())
        await pollRoster()
        openConversation(GROUP_PREFIX + d.conversationId)
      }
    } finally { setSavingGroup(false) }
  }
  const toggleGroupPick = (id: string) => setGroupPick(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })

  useEffect(() => {
    if (!activeId) return
    const id = window.setInterval(() => { if (viewModeRef.current === 'latest') loadConversation(activeId, { silent: true }) }, 3000)
    return () => clearInterval(id)
  }, [activeId, loadConversation])

  useEffect(() => {
    if (viewMode === 'latest' && scrollRef.current && nearBottomRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages, viewMode])

  async function send() {
    if (!activeId || (!text.trim() && !fileRef.current?.files?.length) || sending) return
    setSending(true)
    try {
      const file = fileRef.current?.files?.[0]
      let filePayload: { name: string; contentType: string; dataBase64: string; size: number } | undefined
      if (file) {
        const buf = await file.arrayBuffer()
        let bin = ''; const bytes = new Uint8Array(buf)
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
        filePayload = { name: file.name, contentType: file.type || 'application/octet-stream', dataBase64: btoa(bin), size: file.size }
      }
      const dest = isGroupKey(activeId) ? { conversationId: groupIdOf(activeId) } : { toUserId: activeId }
      const r = await fetch('/api/chat/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...dest, body: text.trim() || undefined, file: filePayload, replyToId: replyTarget?.id }),
      })
      if (r.ok) {
        const m = await r.json() as ChatMsg
        if (m.senderName) myNameRef.current = m.senderName
        nearBottomRef.current = true
        setMessages(prev => [...prev, { ...m, reactions: m.reactions ?? [] }])
        setText(''); if (fileRef.current) fileRef.current.value = ''
        setReplyTarget(null)
        setViewMode('latest')
      }
    } finally { setSending(false) }
  }

  async function reactToMessage(messageId: string, emoji: ChatReactionEmoji) {
    pendingReactions.current.add(messageId)
    setMessages(prev => prev.map(m => m.id === messageId
      ? { ...m, reactions: applyOptimisticReaction(m.reactions ?? [], emoji, myNameRef.current) }
      : m))
    try {
      const r = await fetch(`/api/chat/messages/${messageId}/reaction`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji }),
      })
      if (r.ok) {
        const d = await r.json() as { reactions: ChatReactionSummary[] }
        setMessages(prev => prev.map(m => m.id === messageId ? { ...m, reactions: d.reactions } : m))
      } else if (activeIdRef.current) {
        loadConversation(activeIdRef.current, { silent: true })
      }
    } catch {
      if (activeIdRef.current) loadConversation(activeIdRef.current, { silent: true })
    } finally {
      pendingReactions.current.delete(messageId)
    }
  }

  function startEdit(m: ChatMsg) { setEditingId(m.id); setEditDraft(m.body ?? '') }
  function cancelEdit() { setEditingId(null); setEditDraft('') }
  async function saveEdit(id: string) {
    const body = editDraft.trim()
    if (!body) return
    setMessages(prev => prev.map(m => m.id === id ? { ...m, body, editedAt: new Date().toISOString() } : m))
    setEditingId(null); setEditDraft('')
    try {
      const r = await fetch(`/api/chat/messages/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) })
      if (!r.ok && activeIdRef.current) loadConversation(activeIdRef.current, { silent: true })
    } catch {
      if (activeIdRef.current) loadConversation(activeIdRef.current, { silent: true })
    }
  }
  async function unsendMessage(id: string) {
    if (!window.confirm('Unsend this message? It will be removed for everyone.')) return
    setMessages(prev => prev.map(m => m.id === id ? { ...m, deleted: true, body: null, fileUrl: null, fileName: null } : m))
    try {
      const r = await fetch(`/api/chat/messages/${id}`, { method: 'DELETE' })
      if (!r.ok && activeIdRef.current) loadConversation(activeIdRef.current, { silent: true })
    } catch {
      if (activeIdRef.current) loadConversation(activeIdRef.current, { silent: true })
    }
  }

  async function sendNudge() {
    if (!activeId || isGroupKey(activeId)) return
    const to = activeId
    const r = await fetch('/api/chat/nudge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toUserId: to }) }).catch(() => null)
    if (r && r.ok) {
      setNudgeSent(true)
      window.setTimeout(() => setNudgeSent(false), 2600)
      loadConversation(to, { silent: true })
    }
  }

  function runSearch() {
    if (!activeId) return
    if (!search.trim()) { setViewMode('latest'); loadConversation(activeId); return }
    setViewMode('search'); loadConversation(activeId, { q: search.trim() })
  }
  function jumpToDate(d: string) {
    if (!activeId || !d) return
    setViewMode('date'); loadConversation(activeId, { around: new Date(d).toISOString() })
  }
  function dismissAlert(openIt: boolean) {
    const a = alert
    setAlertQueue(q => q.slice(1))
    if (!a) return
    if (openIt) openConversation(a.fromId)
    else fetch('/api/chat/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ withUserId: a.fromId }) }).then(() => pollRoster()).catch(() => {})
  }

  return (
    <div className={clsx('flex flex-col h-[100dvh] bg-gray-50', wide && 'md:max-w-4xl md:mx-auto md:shadow-xl md:border-x md:border-gray-200')}>
      <style>{`@keyframes mchatStrobe{0%,100%{background:rgba(220,38,38,.95)}50%{background:rgba(250,204,21,.95)}}@keyframes mchatShake{0%,100%{transform:translate(0,0)}25%{transform:translate(-6px,3px)}50%{transform:translate(6px,-3px)}75%{transform:translate(-4px,3px)}}`}</style>

      {/* ALERT MODE */}
      {alert && (
        <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-center text-white px-6 text-center" style={{ animation: 'mchatStrobe 0.4s steps(1) infinite' }}>
          <div style={{ animation: 'mchatShake 0.5s linear infinite' }} className="flex flex-col items-center gap-4">
            <Zap size={64} className="fill-white" />
            <div className="text-3xl font-black drop-shadow">{alert.fromName}</div>
            <div className="text-xl font-bold">needs your immediate attention</div>
            <div className="flex flex-col gap-2 mt-4 w-full max-w-[260px]">
              <button onClick={() => dismissAlert(true)} className="px-6 py-3 rounded-xl bg-white text-red-700 font-bold text-lg shadow-lg">Open chat</button>
              <button onClick={() => dismissAlert(false)} className="px-6 py-3 rounded-xl bg-black/40 text-white font-semibold text-lg border border-white/50">Dismiss</button>
            </div>
            {alertQueue.length > 1 && <div className="mt-2 font-semibold">+{alertQueue.length - 1} more waiting</div>}
          </div>
        </div>
      )}

      {/* HEADER */}
      <header className="bg-amazon-blue text-white px-3 pt-[calc(env(safe-area-inset-top)+12px)] pb-3 flex items-center gap-2 shrink-0">
        {activeId ? (
          <button onClick={() => { setActiveId(null); setMessages([]); setConversationId(null) }} className="p-1 -ml-1 active:bg-white/15 rounded"><ChevronLeft size={22} /></button>
        ) : (
          <Link href={backHref} className="p-1 -ml-1 active:bg-white/15 rounded"><ArrowLeft size={20} /></Link>
        )}
        <div className="flex-1 min-w-0">
          <div className="text-base font-bold truncate flex items-center gap-2">
            {activeGroup ? activeGroup.title : activeUser ? activeUser.name : <>Team Chat {totalUnread > 0 && <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold">{totalUnread > 99 ? '99+' : totalUnread}</span>}</>}
          </div>
          {activeUser && <div className="text-[11px] text-white/70 flex items-center gap-1"><Circle size={7} className={activeUser.online ? 'fill-emerald-400 text-emerald-400' : 'fill-gray-400 text-gray-400'} />{activeUser.online ? 'Active now' : activeUser.lastSeenAt ? `Last seen ${fmtTime(activeUser.lastSeenAt)}` : 'Offline'}</div>}
          {activeGroup && <div className="text-[11px] text-white/70 truncate">{activeGroup.members.length} members · {activeGroup.members.map(m => m.name.split(' ')[0]).join(', ')}</div>}
        </div>
        {!activeId && <MessageSquare size={20} />}
      </header>

      {!activeId ? (
        /* ROSTER */
        <div className="flex-1 overflow-y-auto">
          {pushState === 'prompt' && (
            <button onClick={async () => setPushState(await enablePush())} className="w-full flex items-center gap-2 px-4 py-3 text-left text-[13px] font-medium text-amazon-blue bg-blue-50 border-b border-blue-100 active:bg-blue-100">
              <BellRing size={16} className="shrink-0" />
              <span>Get nudges on this phone even when the app is closed — <span className="underline">enable alerts</span></span>
            </button>
          )}
          {creating ? (
            /* NEW GROUP PANEL */
            <div className="p-4">
              <div className="text-sm font-semibold text-gray-800 mb-2">New group chat</div>
              <input value={groupName} onChange={e => setGroupName(e.target.value)} placeholder="Group name (optional)" className="w-full mb-3 text-[15px] rounded-lg border border-gray-300 bg-white px-3 py-2 outline-none focus:ring-1 focus:ring-amazon-blue" />
              <div className="text-xs text-gray-400 mb-1">Add members ({groupPick.size} selected)</div>
              <div className="rounded-lg border border-gray-200 divide-y divide-gray-100 overflow-hidden">
                {roster.map(u => (
                  <button key={u.id} onClick={() => toggleGroupPick(u.id)} className="w-full flex items-center gap-3 px-3 py-3 text-left active:bg-gray-50">
                    <span className={clsx('w-5 h-5 rounded border flex items-center justify-center shrink-0', groupPick.has(u.id) ? 'bg-amazon-blue border-amazon-blue text-white' : 'border-gray-300')}>{groupPick.has(u.id) && <Check size={13} />}</span>
                    <span className="text-[15px] text-gray-800 truncate">{u.name}</span>
                  </button>
                ))}
              </div>
              <div className="flex gap-2 mt-4">
                <button onClick={() => { setCreating(false); setGroupPick(new Set()); setGroupName('') }} className="flex-1 py-2.5 rounded-lg border border-gray-300 text-gray-600 font-medium">Cancel</button>
                <button onClick={createGroup} disabled={groupPick.size < 1 || savingGroup} className="flex-1 py-2.5 rounded-lg bg-amazon-blue text-white font-semibold disabled:opacity-40">{savingGroup ? 'Creating…' : 'Create group'}</button>
              </div>
            </div>
          ) : (
            <>
              <button onClick={() => setCreating(true)} className="w-full flex items-center gap-3 px-4 py-3.5 text-left text-[15px] font-semibold text-amazon-blue active:bg-gray-100 border-b border-gray-100">
                <span className="w-11 h-11 rounded-full bg-amazon-blue/10 flex items-center justify-center shrink-0"><Plus size={20} /></span>
                New group chat
              </button>
              {groups.map(g => (
                <button key={g.id} onClick={() => openConversation(GROUP_PREFIX + g.id)} className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-100 border-b border-gray-100 text-left">
                  <span className="w-11 h-11 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white shrink-0"><Users size={20} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-gray-900 truncate">{g.title}</span>
                    <span className="block text-xs text-gray-400 truncate">{g.members.length} members</span>
                  </span>
                  {g.unread > 0 && <span className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-full bg-red-500 text-white text-xs font-bold shrink-0">{g.unread}</span>}
                </button>
              ))}
              {roster.length === 0 && groups.length === 0 ? <div className="p-8 text-center text-sm text-gray-400">No other team members.</div> : roster.map(u => (
                <button key={u.id} onClick={() => openConversation(u.id)} className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-100 border-b border-gray-100 text-left">
                  <span className="relative shrink-0">
                    <span className="w-11 h-11 rounded-full bg-gradient-to-br from-amazon-blue to-blue-700 flex items-center justify-center text-white text-base font-bold uppercase">{u.name[0] ?? '?'}</span>
                    <Circle size={12} className={clsx('absolute -bottom-0.5 -right-0.5', u.online ? 'fill-emerald-500 text-white' : 'fill-gray-300 text-white')} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-gray-900 truncate">{u.name}</span>
                    <span className="block text-xs text-gray-400 truncate">{u.online ? 'Active now' : u.lastSeenAt ? `Last seen ${fmtTime(u.lastSeenAt)}` : 'Offline'}</span>
                  </span>
                  {u.nudgeAt ? <Zap size={18} className="fill-red-400 text-red-600 shrink-0 animate-pulse" /> : u.unread > 0 ? <span className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-full bg-red-500 text-white text-xs font-bold shrink-0">{u.unread}</span> : null}
                </button>
              ))}
            </>
          )}
        </div>
      ) : (
        /* CONVERSATION */
        <>
          <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-100 bg-white shrink-0">
            <div className="flex items-center gap-1.5 flex-1 rounded-lg bg-gray-100 px-2.5">
              <Search size={14} className="text-gray-400" />
              <input value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') runSearch() }} placeholder="Search history…" className="flex-1 bg-transparent text-sm py-2 outline-none" />
            </div>
            <label className="flex items-center rounded-lg bg-gray-100 px-2.5 py-2">
              <CalendarDays size={16} className="text-gray-400" />
              <input type="date" onChange={e => jumpToDate(e.target.value)} className="bg-transparent text-xs outline-none w-[20px]" />
            </label>
          </div>
          {viewMode !== 'latest' && (
            <button onClick={() => { setSearch(''); setViewMode('latest'); if (activeId) loadConversation(activeId) }} className="text-xs text-amazon-blue py-1.5 bg-white border-b border-gray-100 shrink-0">← Back to latest messages</button>
          )}

          <div ref={scrollRef}
            data-ptr-ignore=""
            onScroll={e => { const el = e.currentTarget; nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}
            className="flex-1 overflow-y-auto px-3 py-3 space-y-2">
            {loadingMsgs ? <div className="flex justify-center py-8"><Loader2 size={18} className="animate-spin text-gray-400" /></div>
              : messages.length === 0 ? <div className="text-center text-sm text-gray-400 py-8">{viewMode === 'search' ? 'No matches.' : 'No messages yet. Say hi 👋'}</div>
              : messages.map(m => m.kind === 'NUDGE' ? (
                <div key={m.id} className="flex justify-center"><span className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-full px-2.5 py-1"><Zap size={11} className="fill-red-400 text-red-600" /> {m.mine ? 'You requested immediate attention' : 'Requested your immediate attention'}</span></div>
              ) : (
                <div key={m.id} className={clsx('group flex', m.mine ? 'justify-end' : 'justify-start')}>
                  <div className={clsx('max-w-[80%] flex flex-col', m.mine ? 'items-end' : 'items-start')}>
                    {m.deleted ? (
                      <div className="rounded-2xl px-3.5 py-2 text-[15px] italic text-gray-400 border border-dashed border-gray-300">
                        {m.mine ? 'You unsent a message' : 'This message was unsent'}
                      </div>
                    ) : editingId === m.id ? (
                      <div className={clsx('rounded-2xl p-2 w-full min-w-[220px]', m.mine ? 'bg-amazon-blue/10' : 'bg-gray-100')}>
                        <textarea
                          value={editDraft}
                          onChange={e => setEditDraft(e.target.value)}
                          rows={2}
                          autoFocus
                          className="w-full resize-y text-[15px] rounded-md border border-gray-300 bg-white px-2 py-1 outline-none focus:ring-1 focus:ring-amazon-blue"
                        />
                        <div className="flex items-center justify-end gap-2 mt-1.5">
                          <button onClick={cancelEdit} className="text-xs px-2.5 py-1 rounded text-gray-500">Cancel</button>
                          <button onClick={() => saveEdit(m.id)} disabled={!editDraft.trim()} className="text-xs px-2.5 py-1 rounded bg-amazon-blue text-white disabled:opacity-40">Save</button>
                        </div>
                      </div>
                    ) : (
                      <div
                        onClick={wide ? undefined : () => setActionsFor(actionsFor === m.id ? null : m.id)}
                        className={clsx('rounded-2xl px-3.5 py-2 text-[15px] select-text', m.mine ? 'bg-amazon-blue text-white rounded-br-sm' : 'bg-white border border-gray-200 rounded-bl-sm')}
                        style={{ WebkitUserSelect: 'text', userSelect: 'text', WebkitTouchCallout: 'default' }}>
                        {activeGroup && !m.mine && <div className="text-[11px] font-semibold text-indigo-500 mb-0.5">{m.senderName}</div>}
                        {m.replyTo && (
                          <div className={clsx('mb-1 rounded-md px-2 py-1 text-[12px] border-l-2', m.mine ? 'bg-white/15 border-white/60' : 'bg-gray-100 border-amazon-blue')}>
                            <div className={clsx('font-semibold', m.mine ? 'text-white/90' : 'text-amazon-blue')}>{m.replyTo.senderName}</div>
                            <div className={clsx('truncate', m.mine ? 'text-white/80' : 'text-gray-600', m.replyTo.deleted && 'italic')}>{m.replyTo.snippet || (m.replyTo.deleted ? 'Unsent message' : '')}</div>
                          </div>
                        )}
                        {m.body && <ChatMessageBody text={m.body} mine={m.mine} />}
                        {m.fileUrl && (
                          <a href={m.fileUrl} target="_blank" rel="noopener noreferrer" className={clsx('mt-1 flex items-center gap-1.5 text-sm underline', m.mine ? 'text-white/90' : 'text-amazon-blue')}>
                            <Paperclip size={13} /> {m.fileName}{m.fileSize ? ` · ${fmtSize(m.fileSize)}` : ''}
                          </a>
                        )}
                        <div className={clsx('text-[10px] mt-0.5', m.mine ? 'text-white/60' : 'text-gray-400')}>{fmtTime(m.createdAt)}{m.editedAt && <span className="ml-1 italic">· Edited</span>}</div>
                      </div>
                    )}
                    {!m.deleted && editingId !== m.id && (wide ? true : actionsFor === m.id) && (
                      <div className={clsx('flex items-center gap-3 mt-0.5 px-1', wide && 'opacity-0 group-hover:opacity-100 transition-opacity')}>
                        <button onClick={() => { setReplyTarget({ id: m.id, senderName: m.mine ? 'yourself' : m.senderName, snippet: replySnippet(m) }); setActionsFor(null) }} className="inline-flex items-center gap-1 text-[11px] text-gray-400 active:text-amazon-blue"><Reply size={11} /> Reply</button>
                        {m.mine && m.kind === 'MESSAGE' && withinEditWindow(m.createdAt) && (
                          <>
                            <button onClick={() => startEdit(m)} className="inline-flex items-center gap-1 text-[11px] text-gray-400 active:text-amazon-blue"><Pencil size={11} /> Edit</button>
                            <button onClick={() => unsendMessage(m.id)} className="inline-flex items-center gap-1 text-[11px] text-gray-400 active:text-red-600"><Trash2 size={11} /> Unsend</button>
                          </>
                        )}
                      </div>
                    )}
                    {!m.deleted && editingId !== m.id && (
                      <ChatMessageReactions reactions={m.reactions ?? []} alignEnd={m.mine} onToggle={emoji => reactToMessage(m.id, emoji)} revealOnHover={wide} expanded={wide ? undefined : actionsFor === m.id} />
                    )}
                  </div>
                </div>
              ))}
          </div>

          {/* Composer */}
          <div className="border-t border-gray-100 bg-white p-2 pb-[calc(env(safe-area-inset-bottom)+8px)] shrink-0">
            {replyTarget && (
              <div className="flex items-center gap-2 mb-1.5 px-2.5 py-1.5 rounded-lg bg-gray-100 border-l-2 border-amazon-blue">
                <Reply size={14} className="shrink-0 text-amazon-blue" />
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-semibold text-amazon-blue">Replying to {replyTarget.senderName}</div>
                  <div className="text-[12px] text-gray-500 truncate">{replyTarget.snippet || '…'}</div>
                </div>
                <button onClick={() => setReplyTarget(null)} className="shrink-0 text-gray-400 active:text-gray-700"><X size={16} /></button>
              </div>
            )}
            <div className="flex items-end gap-1.5">
              <button onClick={() => fileRef.current?.click()} className="shrink-0 p-2.5 rounded-lg text-gray-400 active:bg-gray-100"><Paperclip size={20} /></button>
              <input ref={fileRef} type="file" className="hidden" onChange={() => { if (fileRef.current?.files?.length) send() }} />
              <textarea value={text} onChange={e => setText(e.target.value)} rows={2} placeholder="Message…" className="flex-1 resize-none min-h-[52px] max-h-44 text-[15px] rounded-2xl border border-gray-300 bg-white px-3.5 py-2 outline-none focus:ring-1 focus:ring-amazon-blue" />
              <button onClick={send} disabled={sending || !text.trim()} className="shrink-0 p-2.5 rounded-full bg-amazon-blue text-white active:bg-blue-700 disabled:opacity-40">{sending ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />}</button>
            </div>
            {!activeGroup && (
              <button onClick={sendNudge} disabled={nudgeSent} className={clsx('mt-2 w-full flex items-center justify-center gap-1.5 text-sm font-bold border rounded-xl py-2.5', nudgeSent ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : 'text-red-600 bg-red-50 border-red-200 active:bg-red-100')}>
                <Zap size={15} className={nudgeSent ? 'fill-emerald-400 text-emerald-600' : 'fill-red-400 text-red-600'} /> {nudgeSent ? 'Attention requested ✓' : 'Request Immediate Attention'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
