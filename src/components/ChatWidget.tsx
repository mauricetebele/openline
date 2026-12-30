'use client'
/**
 * Company chat — a global, always-on, draggable/shrinkable widget (default
 * bottom-right) for internal users (ADMIN / EMPLOYEE). Presence, 1:1 DMs with
 * file sending, searchable history, jump-to-date, and "Request Immediate
 * Attention" which flips the target's screen into an aggressive alert mode.
 *
 * Real-time is poll-based (Vercel has no persistent sockets): the roster/unread/
 * nudge feed polls every 4s; an open thread polls every 3s.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { clsx } from 'clsx'
import { useChatDock } from '@/context/ChatContext'
import {
  MessageSquare, X, Search, CalendarDays, Paperclip, Send, Zap, ChevronLeft, Circle, Loader2, BellRing, Users, Plus, Check, Pencil, Trash2, Maximize2, Reply,
} from 'lucide-react'
import { currentPushState, enablePush, type PushState } from '@/lib/push-client'
import { ChatMessageBody } from '@/components/ChatMessageBody'
import { ChatMessageReactions } from '@/components/ChatMessageReactions'
import { applyOptimisticReaction, type ChatReactionEmoji, type ChatReactionSummary } from '@/lib/chat-reactions'
import { postChatVisibility } from '@/lib/chat-visibility-client'
import { useAuth } from '@/context/AuthContext'

interface RosterUser { id: string; name: string; email: string; online: boolean; lastSeenAt: string | null; unread: number; nudgeAt: string | null }
interface GroupRow { id: string; title: string; members: { id: string; name: string }[]; lastMessageAt: string | null; unread: number }
interface ChatReplyPreview { id: string; senderName: string; snippet: string; deleted: boolean }
interface ChatMsg { id: string; senderId: string; senderName: string; mine: boolean; kind: string; body: string | null; fileName: string | null; fileUrl: string | null; fileSize: number | null; fileMimeType: string | null; readAt: string | null; createdAt: string; editedAt?: string | null; deleted?: boolean; replyTo?: ChatReplyPreview | null; reactions?: ChatReactionSummary[] }

const EDIT_WINDOW_MS = 3 * 60 * 60 * 1000
function withinEditWindow(createdAt: string) { return Date.now() - new Date(createdAt).getTime() < EDIT_WINDOW_MS }
function replySnippet(m: ChatMsg): string { return m.deleted ? 'Unsent message' : (m.body ?? (m.fileName ? `📎 ${m.fileName}` : '')).slice(0, 140) }

// Active conversation key: a userId for a DM, or "g:<conversationId>" for a group.
const GROUP_PREFIX = 'g:'
const isGroupKey = (k: string) => k.startsWith(GROUP_PREFIX)
const groupIdOf = (k: string) => k.slice(GROUP_PREFIX.length)

const PANEL_W = 360, PANEL_H = 520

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
  } catch { /* audio not available */ }
}

export default function ChatWidget() {
  // Open/unread/pop state is shared with the docked TopNav button via context.
  const { isInternal, open, setOpen, setUnread, bumpPop } = useChatDock()
  const { user } = useAuth()

  const [roster, setRoster] = useState<RosterUser[]>([])
  const [groups, setGroups] = useState<GroupRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  // Group creation panel.
  const [creating, setCreating] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [groupPick, setGroupPick] = useState<Set<string>>(new Set())
  const [savingGroup, setSavingGroup] = useState(false)
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [loadingMsgs, setLoadingMsgs] = useState(false)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [replyTarget, setReplyTarget] = useState<{ id: string; senderName: string; snippet: string } | null>(null)
  const [search, setSearch] = useState('')
  const [viewMode, setViewMode] = useState<'latest' | 'search' | 'date'>('latest')
  // Queue of pending nudge alerts (head is shown full-screen). Queued so two people
  // nudging at once both get through — the second shows when the first is dismissed.
  const [alertQueue, setAlertQueue] = useState<{ fromId: string; fromName: string; at: string }[]>([])
  const [nudgeSent, setNudgeSent] = useState(false)
  const [pushState, setPushState] = useState<PushState | 'unknown'>('unknown')

  const scrollRef = useRef<HTMLDivElement>(null)
  // Only auto-scroll to the newest message when the user is already at the bottom,
  // so reading older/long messages isn't interrupted by the 3s poll.
  const nearBottomRef = useRef(true)
  const fileRef = useRef<HTMLInputElement>(null)
  const prevUnread = useRef(0)
  // Per-sender newest nudge timestamp we've already alerted on. Dedupes across the
  // roster poll and the open-thread poll (either may see a nudge first) and makes a
  // repeat click (always a newer timestamp) fire again. Survives read-state races.
  const alertedNudges = useRef<Map<string, string>>(new Map())
  const activeIdRef = useRef<string | null>(null)
  activeIdRef.current = activeId
  const viewModeRef = useRef(viewMode); viewModeRef.current = viewMode
  const meIdRef = useRef<string | null>(null)
  const pendingReactions = useRef<Set<string>>(new Set())
  const conversationIdRef = useRef<string | null>(null)
  conversationIdRef.current = conversationId

  const alert = alertQueue[0] ?? null

  // Fire a nudge alert exactly once per (sender, timestamp). Called from both the
  // roster poll (pending unread nudges) and the thread poll (a NUDGE message that
  // arrives while that thread is open) so an open thread's auto-read can't swallow it.
  const maybeAlert = useCallback((fromId: string, fromName: string, at: string) => {
    if (fromId === meIdRef.current) return
    if (alertedNudges.current.get(fromId) === at) return
    alertedNudges.current.set(fromId, at)
    setAlertQueue(q => (q.some(a => a.fromId === fromId && a.at === at) ? q : [...q, { fromId, fromName, at }]))
    beep()
    try { navigator.vibrate?.([200, 100, 200, 100, 400]) } catch { /* */ }
  }, [])

  const activeUser = activeId && !isGroupKey(activeId) ? (roster.find(u => u.id === activeId) ?? null) : null
  const activeGroup = activeId && isGroupKey(activeId) ? (groups.find(g => g.id === groupIdOf(activeId)) ?? null) : null

  // ── Web Push: so nudges still reach me with the tab closed / phone asleep ──
  useEffect(() => {
    if (!isInternal) return
    const s = currentPushState()
    setPushState(s)
    // Already granted → re-register silently (keeps the server subscription fresh).
    if (s === 'enabled') enablePush().then(setPushState).catch(() => {})
  }, [isInternal])

  // Tell the SW whether chat is open so it can suppress chat pushes while visible.
  useEffect(() => {
    if (!isInternal) return
    const notify = () => {
      const chatOpen = open && document.visibilityState === 'visible'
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
  }, [isInternal, open, conversationId])

  // ── Roster / unread / nudge poll (always, every 4s) ───────────────────────
  const pollRoster = useCallback(async () => {
    try {
      const r = await fetch('/api/chat/users', { cache: 'no-store' })
      if (!r.ok) return
      const d = await r.json() as { users: RosterUser[]; groups?: GroupRow[]; totalUnread: number; me?: { id: string }; nudges?: { fromId: string; fromName: string; at: string }[]; nudge: { fromId: string; fromName: string; at: string } | null }
      if (d.me?.id) meIdRef.current = d.me.id
      setRoster(d.users); setGroups(d.groups ?? [])
      // Report unread to the docked nav button; "pop" it when a new message lands.
      setUnread(d.totalUnread)
      if (d.totalUnread > prevUnread.current) bumpPop()
      prevUnread.current = d.totalUnread
      // Every pending nudge for me fires (deduped by maybeAlert). A deliberate
      // "immediate attention" always alerts — even if I'm viewing that thread.
      const nudges = d.nudges ?? (d.nudge ? [d.nudge] : [])
      for (const n of nudges) maybeAlert(n.fromId, n.fromName, n.at)
    } catch { /* */ }
  }, [maybeAlert, setUnread, bumpPop])
  useEffect(() => {
    if (!isInternal) return
    pollRoster()
    const id = window.setInterval(pollRoster, 4000)
    // Background tabs throttle setInterval to ~1/min, so a nudge can sit undelivered.
    // Poll immediately whenever the tab/window regains focus to catch up fast.
    const onVisible = () => { if (document.visibilityState === 'visible') pollRoster() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible) }
  }, [isInternal, pollRoster])

  // ── Conversation load + mark read ─────────────────────────────────────────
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
        setMessages(prev => d.messages.map(m => {
          if (!pendingReactions.current.has(m.id)) return { ...m, reactions: m.reactions ?? [] }
          const local = prev.find(p => p.id === m.id)
          return { ...m, reactions: local?.reactions ?? m.reactions ?? [] }
        }))
        if (!opts?.q && !opts?.around) {
          // A NUDGE that lands while this (DM) thread is open still fires its
          // alert — detect it before the mark-read below clears its unread state.
          if (!group) {
            const peerNudge = [...d.messages].reverse().find(m => m.kind === 'NUDGE' && !m.mine && m.readAt === null)
            if (peerNudge) maybeAlert(peerNudge.senderId, peerNudge.senderName, peerNudge.createdAt)
          }
          // mark read + clear badge
          fetch('/api/chat/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) }).then(() => pollRoster()).catch(() => {})
        }
      }
    } finally { if (!opts?.silent) setLoadingMsgs(false) }
  }, [pollRoster, maybeAlert])

  function openConversation(userId: string) {
    nearBottomRef.current = true
    setActiveId(userId); setSearch(''); setViewMode('latest'); setMessages([])
    setConversationId(isGroupKey(userId) ? groupIdOf(userId) : null)
    setOpen(true)
    loadConversation(userId)
    setAlertQueue(q => q.filter(a => a.fromId !== userId))
  }

  // Poll the open thread (latest view only) every 3s.
  useEffect(() => {
    if (!open || !activeId) return
    const id = window.setInterval(() => {
      if (viewModeRef.current === 'latest') loadConversation(activeId, { silent: true })
    }, 3000)
    return () => clearInterval(id)
  }, [open, activeId, loadConversation])

  // Keep scrolled to the newest message in latest view — but only if the user is
  // already near the bottom (don't yank them down while reading older messages).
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
        nearBottomRef.current = true // my own send should scroll into view
        setMessages(prev => [...prev, { ...m, reactions: m.reactions ?? [] }])
        setText(''); if (fileRef.current) fileRef.current.value = ''
        setReplyTarget(null)
        setViewMode('latest')
      }
    } finally { setSending(false) }
  }

  async function reactToMessage(messageId: string, emoji: ChatReactionEmoji) {
    const myName = user?.name || 'You'
    pendingReactions.current.add(messageId)
    setMessages(prev => prev.map(m => m.id === messageId
      ? { ...m, reactions: applyOptimisticReaction(m.reactions ?? [], emoji, myName) }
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

  function startEdit(m: ChatMsg) {
    setEditingId(m.id)
    setEditDraft(m.body ?? '')
  }
  function cancelEdit() {
    setEditingId(null)
    setEditDraft('')
  }
  async function saveEdit(id: string) {
    const body = editDraft.trim()
    if (!body) return
    setMessages(prev => prev.map(m => m.id === id ? { ...m, body, editedAt: new Date().toISOString() } : m))
    setEditingId(null)
    setEditDraft('')
    try {
      const r = await fetch(`/api/chat/messages/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      })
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
      loadConversation(to, { silent: true }) // surface the nudge chip in our own thread
    }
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
  const toggleGroupPick = (id: string) => setGroupPick(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n
  })

  function runSearch() {
    if (!activeId) return
    if (!search.trim()) { setViewMode('latest'); loadConversation(activeId); return }
    setViewMode('search'); loadConversation(activeId, { q: search.trim() })
  }
  function jumpToDate(d: string) {
    if (!activeId || !d) return
    setViewMode('date'); loadConversation(activeId, { around: new Date(d).toISOString() })
  }
  async function dismissAlert(openIt: boolean) {
    const a = alert
    setAlertQueue(q => q.slice(1))
    if (!a) return
    if (openIt) openConversation(a.fromId)
    else fetch('/api/chat/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ withUserId: a.fromId }) }).then(() => pollRoster()).catch(() => {})
  }

  if (!isInternal) return null

  return (
    <>
      <style>{`@keyframes chatShake{0%,100%{transform:translate(0,0)}10%{transform:translate(-8px,4px)}20%{transform:translate(8px,-4px)}30%{transform:translate(-8px,-4px)}40%{transform:translate(8px,4px)}50%{transform:translate(-6px,2px)}60%{transform:translate(6px,-2px)}70%{transform:translate(-4px,4px)}80%{transform:translate(4px,-4px)}90%{transform:translate(-2px,2px)}}@keyframes chatStrobe{0%,100%{background:rgba(220,38,38,.85)}50%{background:rgba(250,204,21,.85)}}`}</style>

      {/* ALERT MODE — aggressive nudge */}
      {alert && (
        <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-center text-white" style={{ animation: 'chatStrobe 0.4s steps(1) infinite' }}>
          <div style={{ animation: 'chatShake 0.5s linear infinite' }} className="flex flex-col items-center gap-4 text-center px-6">
            <Zap size={72} className="fill-white" />
            <div className="text-4xl font-black drop-shadow">{alert.fromName}</div>
            <div className="text-2xl font-bold">needs your immediate attention</div>
            <div className="flex gap-3 mt-4">
              <button onClick={() => dismissAlert(true)} className="px-6 py-3 rounded-xl bg-white text-red-700 font-bold text-lg shadow-lg hover:bg-gray-100">Open chat</button>
              <button onClick={() => dismissAlert(false)} className="px-6 py-3 rounded-xl bg-black/40 text-white font-semibold text-lg border border-white/50 hover:bg-black/60">Dismiss</button>
            </div>
            {alertQueue.length > 1 && <div className="mt-3 text-base font-semibold drop-shadow">+{alertQueue.length - 1} more waiting</div>}
          </div>
        </div>
      )}

      {/* DOCKED PANEL — opens from the TopNav button; close to redock */}
      {open && (
        <div className="fixed z-[900] bottom-4 right-4 max-w-[calc(100vw-2rem)]">
          <div className="flex flex-col rounded-2xl bg-white dark:bg-gray-900 shadow-2xl border border-gray-200 dark:border-gray-700 overflow-hidden" style={{ width: `min(${PANEL_W}px, calc(100vw - 2rem))`, height: `min(${PANEL_H}px, calc(100vh - 5rem))` }}>
            {/* Header */}
            <div className="flex items-center gap-2 px-3 py-2.5 bg-amazon-blue text-white shrink-0">
              {activeId ? (
                <button onClick={() => { setActiveId(null); setMessages([]); setConversationId(null) }} className="hover:bg-white/15 rounded p-0.5"><ChevronLeft size={18} /></button>
              ) : <MessageSquare size={16} />}
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold truncate">{activeGroup ? activeGroup.title : activeUser ? activeUser.name : 'Team Chat'}</div>
                {activeUser && <div className="text-[10px] text-white/70 flex items-center gap-1"><Circle size={7} className={activeUser.online ? 'fill-emerald-400 text-emerald-400' : 'fill-gray-400 text-gray-400'} />{activeUser.online ? 'Active now' : activeUser.lastSeenAt ? `Last seen ${fmtTime(activeUser.lastSeenAt)}` : 'Offline'}</div>}
                {activeGroup && <div className="text-[10px] text-white/70 truncate">{activeGroup.members.length} members · {activeGroup.members.map(m => m.name.split(' ')[0]).join(', ')}</div>}
              </div>
              <a href="/chat" target="_blank" rel="noopener noreferrer" title="Open full-screen chat in a new tab" className="hover:bg-white/15 rounded p-0.5"><Maximize2 size={15} /></a>
              <button onClick={() => setOpen(false)} title="Close (redock to nav)" className="hover:bg-white/15 rounded p-0.5"><X size={16} /></button>
            </div>

            {!activeId ? (
              /* ROSTER */
              <div className="flex-1 overflow-y-auto">
                {pushState === 'prompt' && (
                  <button
                    onClick={async () => setPushState(await enablePush())}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-[11px] font-medium text-amazon-blue bg-blue-50 dark:bg-blue-900/20 border-b border-blue-100 dark:border-blue-900 hover:bg-blue-100 dark:hover:bg-blue-900/40">
                    <BellRing size={14} className="shrink-0" />
                    <span>Get nudges on your phone &amp; when this tab is closed — <span className="underline">enable alerts</span></span>
                  </button>
                )}
                {creating ? (
                  /* NEW GROUP PANEL */
                  <div className="p-3">
                    <div className="text-xs font-semibold text-gray-700 dark:text-gray-200 mb-2">New group chat</div>
                    <input value={groupName} onChange={e => setGroupName(e.target.value)} placeholder="Group name (optional)" className="w-full mb-2 text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 outline-none focus:ring-1 focus:ring-amazon-blue" />
                    <div className="text-[11px] text-gray-400 mb-1">Add members ({groupPick.size} selected)</div>
                    <div className="max-h-[230px] overflow-y-auto rounded-md border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-800">
                      {roster.map(u => (
                        <button key={u.id} onClick={() => toggleGroupPick(u.id)} className="w-full flex items-center gap-2 px-2.5 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-800">
                          <span className={clsx('w-4 h-4 rounded border flex items-center justify-center shrink-0', groupPick.has(u.id) ? 'bg-amazon-blue border-amazon-blue text-white' : 'border-gray-300 dark:border-gray-600')}>{groupPick.has(u.id) && <Check size={11} />}</span>
                          <span className="text-sm text-gray-800 dark:text-gray-100 truncate">{u.name}</span>
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2 mt-3">
                      <button onClick={() => { setCreating(false); setGroupPick(new Set()); setGroupName('') }} className="flex-1 text-xs py-2 rounded-md border border-gray-300 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800">Cancel</button>
                      <button onClick={createGroup} disabled={groupPick.size < 1 || savingGroup} className="flex-1 text-xs font-semibold py-2 rounded-md bg-amazon-blue text-white disabled:opacity-40">{savingGroup ? 'Creating…' : 'Create group'}</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button onClick={() => setCreating(true)} className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left text-sm font-medium text-amazon-blue hover:bg-gray-50 dark:hover:bg-gray-800 border-b border-gray-100 dark:border-gray-800">
                      <span className="w-8 h-8 rounded-full bg-amazon-blue/10 flex items-center justify-center shrink-0"><Plus size={16} /></span>
                      New group chat
                    </button>
                    {groups.map(g => (
                      <button key={g.id} onClick={() => openConversation(GROUP_PREFIX + g.id)} className="w-full flex items-center gap-2.5 px-3 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-800 border-b border-gray-100 dark:border-gray-800 text-left">
                        <span className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white shrink-0"><Users size={15} /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{g.title}</span>
                          <span className="block text-[11px] text-gray-400 truncate">{g.members.length} members</span>
                        </span>
                        {g.unread > 0 && <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold shrink-0">{g.unread}</span>}
                      </button>
                    ))}
                    {roster.length === 0 && groups.length === 0 ? <div className="p-6 text-center text-xs text-gray-400">No other team members.</div> : roster.map(u => (
                      <button key={u.id} onClick={() => openConversation(u.id)} className="w-full flex items-center gap-2.5 px-3 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-800 border-b border-gray-100 dark:border-gray-800 text-left">
                        <span className="relative shrink-0">
                          <span className="w-8 h-8 rounded-full bg-gradient-to-br from-amazon-blue to-blue-700 flex items-center justify-center text-white text-xs font-bold uppercase">{u.name[0] ?? '?'}</span>
                          <Circle size={10} className={clsx('absolute -bottom-0.5 -right-0.5', u.online ? 'fill-emerald-500 text-white' : 'fill-gray-300 text-white')} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{u.name}</span>
                          <span className="block text-[11px] text-gray-400 truncate">{u.online ? 'Active now' : u.lastSeenAt ? `Last seen ${fmtTime(u.lastSeenAt)}` : 'Offline'}</span>
                        </span>
                        {u.nudgeAt ? <Zap size={14} className="fill-red-400 text-red-600 shrink-0 animate-pulse" /> : u.unread > 0 ? <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold shrink-0">{u.unread}</span> : null}
                      </button>
                    ))}
                  </>
                )}
              </div>
            ) : (
              /* CONVERSATION */
              <>
                <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-gray-100 dark:border-gray-800 shrink-0">
                  <div className="flex items-center gap-1 flex-1 rounded-md bg-gray-100 dark:bg-gray-800 px-2">
                    <Search size={12} className="text-gray-400" />
                    <input value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') runSearch() }} placeholder="Search history…" className="flex-1 bg-transparent text-xs py-1.5 outline-none" />
                  </div>
                  <label title="Jump to a date" className="flex items-center rounded-md bg-gray-100 dark:bg-gray-800 px-1.5 cursor-pointer">
                    <CalendarDays size={13} className="text-gray-400" />
                    <input type="date" onChange={e => jumpToDate(e.target.value)} className="bg-transparent text-[11px] py-1.5 outline-none w-[18px] focus:w-[120px] transition-all" />
                  </label>
                </div>
                {viewMode !== 'latest' && (
                  <button onClick={() => { setSearch(''); setViewMode('latest'); if (activeId) loadConversation(activeId) }} className="text-[11px] text-amazon-blue py-1 hover:underline shrink-0">← Back to latest messages</button>
                )}

                <div ref={scrollRef}
                  onScroll={e => { const el = e.currentTarget; nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }}
                  className="flex-1 overflow-y-auto px-3 py-2 space-y-2 bg-gray-50/50 dark:bg-gray-900">
                  {loadingMsgs ? <div className="flex justify-center py-6"><Loader2 size={16} className="animate-spin text-gray-400" /></div>
                    : messages.length === 0 ? <div className="text-center text-xs text-gray-400 py-6">{viewMode === 'search' ? 'No matches.' : 'No messages yet. Say hi 👋'}</div>
                    : messages.map(m => m.kind === 'NUDGE' ? (
                      <div key={m.id} className="flex justify-center"><span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-full px-2 py-0.5"><Zap size={10} className="fill-red-400 text-red-600" /> {m.mine ? 'You requested immediate attention' : 'Requested your immediate attention'}</span></div>
                    ) : (
                      <div key={m.id} className={clsx('group flex items-center gap-1', m.mine ? 'justify-end' : 'justify-start')}>
                        {!m.deleted && editingId !== m.id && (
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0 order-first">
                            <button onClick={() => setReplyTarget({ id: m.id, senderName: m.mine ? 'yourself' : m.senderName, snippet: replySnippet(m) })} title="Reply" className="p-1 rounded text-gray-400 hover:text-amazon-blue hover:bg-gray-100 dark:hover:bg-gray-800"><Reply size={13} /></button>
                            {m.mine && m.kind === 'MESSAGE' && withinEditWindow(m.createdAt) && (
                              <>
                                <button onClick={() => startEdit(m)} title="Edit (within 5 min)" className="p-1 rounded text-gray-400 hover:text-amazon-blue hover:bg-gray-100 dark:hover:bg-gray-800"><Pencil size={12} /></button>
                                <button onClick={() => unsendMessage(m.id)} title="Unsend (within 5 min)" className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-gray-100 dark:hover:bg-gray-800"><Trash2 size={12} /></button>
                              </>
                            )}
                          </div>
                        )}
                        <div className={clsx('max-w-[78%] flex flex-col', m.mine ? 'items-end' : 'items-start')}>
                          {m.deleted ? (
                            <div className="rounded-2xl px-3 py-1.5 text-sm italic text-gray-400 border border-dashed border-gray-300 dark:border-gray-700">
                              {m.mine ? 'You unsent a message' : 'This message was unsent'}
                            </div>
                          ) : editingId === m.id ? (
                            <div className={clsx('rounded-2xl p-2 w-full min-w-[200px]', m.mine ? 'bg-amazon-blue/10 dark:bg-amazon-blue/20' : 'bg-gray-100 dark:bg-gray-800')}>
                              <textarea
                                value={editDraft}
                                onChange={e => setEditDraft(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEdit(m.id) } if (e.key === 'Escape') cancelEdit() }}
                                rows={2}
                                autoFocus
                                className="w-full resize-y text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 py-1 outline-none focus:ring-1 focus:ring-amazon-blue"
                              />
                              <div className="flex items-center justify-end gap-1.5 mt-1">
                                <button onClick={cancelEdit} className="text-[11px] px-2 py-0.5 rounded text-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700">Cancel</button>
                                <button onClick={() => saveEdit(m.id)} disabled={!editDraft.trim()} className="text-[11px] px-2 py-0.5 rounded bg-amazon-blue text-white disabled:opacity-40">Save</button>
                              </div>
                            </div>
                          ) : (
                            <div className={clsx('rounded-2xl px-3 py-1.5 text-sm select-text', m.mine ? 'bg-amazon-blue text-white rounded-br-sm' : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-bl-sm')}
                              style={{ WebkitUserSelect: 'text', userSelect: 'text', WebkitTouchCallout: 'default' }}>
                              {activeGroup && !m.mine && <div className="text-[10px] font-semibold text-indigo-500 dark:text-indigo-400 mb-0.5">{m.senderName}</div>}
                              {m.replyTo && (
                                <div className={clsx('mb-1 rounded-md px-2 py-1 text-[11px] border-l-2', m.mine ? 'bg-white/15 border-white/60' : 'bg-gray-100 dark:bg-gray-700/50 border-amazon-blue')}>
                                  <div className={clsx('font-semibold', m.mine ? 'text-white/90' : 'text-amazon-blue')}>{m.replyTo.senderName}</div>
                                  <div className={clsx('truncate', m.mine ? 'text-white/80' : 'text-gray-600 dark:text-gray-300', m.replyTo.deleted && 'italic')}>{m.replyTo.snippet || (m.replyTo.deleted ? 'Unsent message' : '')}</div>
                                </div>
                              )}
                              {m.body && <ChatMessageBody text={m.body} mine={m.mine} />}
                              {m.fileUrl && (
                                <a href={m.fileUrl} target="_blank" rel="noopener noreferrer" className={clsx('mt-1 flex items-center gap-1.5 text-xs underline', m.mine ? 'text-white/90' : 'text-amazon-blue')}>
                                  <Paperclip size={12} /> {m.fileName}{m.fileSize ? ` · ${fmtSize(m.fileSize)}` : ''}
                                </a>
                              )}
                              <div className={clsx('text-[9px] mt-0.5', m.mine ? 'text-white/60' : 'text-gray-400')}>{fmtTime(m.createdAt)}{m.editedAt && <span className="ml-1 italic">· Edited</span>}</div>
                            </div>
                          )}
                          {!m.deleted && editingId !== m.id && (
                            <ChatMessageReactions reactions={m.reactions ?? []} alignEnd={m.mine} onToggle={emoji => reactToMessage(m.id, emoji)} revealOnHover />
                          )}
                        </div>
                      </div>
                    ))}
                </div>

                {/* Composer */}
                <div className="border-t border-gray-100 dark:border-gray-800 p-2 shrink-0">
                  {replyTarget && (
                    <div className="flex items-center gap-2 mb-1.5 px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-800 border-l-2 border-amazon-blue">
                      <Reply size={13} className="shrink-0 text-amazon-blue" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold text-amazon-blue">Replying to {replyTarget.senderName}</div>
                        <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{replyTarget.snippet || '…'}</div>
                      </div>
                      <button onClick={() => setReplyTarget(null)} className="shrink-0 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"><X size={14} /></button>
                    </div>
                  )}
                  <div className="flex items-end gap-1.5">
                    <button onClick={() => fileRef.current?.click()} title="Attach a file" className="shrink-0 p-2 rounded-lg text-gray-400 hover:text-amazon-blue hover:bg-gray-100 dark:hover:bg-gray-800"><Paperclip size={16} /></button>
                    <input ref={fileRef} type="file" className="hidden" onChange={() => { if (fileRef.current?.files?.length) send() }} />
                    <textarea value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send() } }} rows={3} placeholder="Message… (Ctrl+Enter to send, Enter for a new line)" className="flex-1 resize-y min-h-[72px] max-h-56 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 outline-none focus:ring-1 focus:ring-amazon-blue" />
                    <button onClick={send} disabled={sending || (!text.trim())} title="Send" className="shrink-0 p-2 rounded-lg bg-amazon-blue text-white hover:bg-blue-700 disabled:opacity-40">{sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}</button>
                  </div>
                  {!activeGroup && (
                    <button onClick={sendNudge} disabled={nudgeSent} title="Blasts the other person's screen with an impossible-to-miss alert (and their phone / desktop app if they're away)" className={clsx('mt-1.5 w-full flex items-center justify-center gap-1.5 text-[11px] font-bold border rounded-lg py-1.5 transition-colors', nudgeSent ? 'text-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800' : 'text-red-600 bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 hover:bg-red-100 dark:hover:bg-red-900/40')}>
                      <Zap size={12} className={nudgeSent ? 'fill-emerald-400 text-emerald-600' : 'fill-red-400 text-red-600'} /> {nudgeSent ? 'Attention requested ✓' : 'Request Immediate Attention'}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
