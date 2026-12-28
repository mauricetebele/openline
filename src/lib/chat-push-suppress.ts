/**
 * Decide whether a Web Push should be suppressed because chat is already open
 * in a visible window. Nudges (`olm-nudge`) are never suppressed.
 *
 * The service worker mirrors this logic (it cannot import app modules). Keep
 * the two in sync when changing suppression rules.
 */

export type ChatPushPayloadLike = {
  kind?: string
  tag?: string
  conversationId?: string | null
}

export type ChatVisibilityClient = {
  id: string
  url: string
  visibilityState?: string
}

export type TrackedChatVisibility = {
  open: boolean
  conversationId?: string | null
}

export function isChatPush(data: ChatPushPayloadLike): boolean {
  if (data.kind === 'chat') return true
  return typeof data.tag === 'string' && data.tag.startsWith('olm-chat-')
}

export function isNudgePush(data: ChatPushPayloadLike): boolean {
  if (data.kind === 'nudge') return true
  return data.tag === 'olm-nudge' || (!data.tag && data.kind !== 'chat')
}

/** Dedicated chat pages — fallback when the SW restarted while the page stayed open. */
export function isDedicatedChatPath(url: string): boolean {
  try {
    const path = new URL(url, 'https://openline.local').pathname
    return path === '/chat' || path.startsWith('/chat/') || path === '/m/chat' || path.startsWith('/m/chat/')
  } catch {
    return false
  }
}

function trackedFor(
  tracked: Map<string, TrackedChatVisibility> | Record<string, TrackedChatVisibility>,
  clientId: string,
): TrackedChatVisibility | undefined {
  if (tracked instanceof Map) return tracked.get(clientId)
  return tracked[clientId]
}

/**
 * Suppress a chat notification when ANY visible client has chat open.
 * If both the push and the tracked client carry a conversationId, a matching
 * conversation suppresses; an open chat widget/page also suppresses even when
 * the ids differ or one side is missing (chat is already on screen).
 */
export function shouldSuppressChatPush(opts: {
  data: ChatPushPayloadLike
  clients: ChatVisibilityClient[]
  tracked: Map<string, TrackedChatVisibility> | Record<string, TrackedChatVisibility>
}): boolean {
  if (!isChatPush(opts.data) || isNudgePush(opts.data)) return false

  for (const client of opts.clients) {
    if (client.visibilityState !== 'visible') continue

    const state = trackedFor(opts.tracked, client.id)
    if (state?.open) {
      const pushConvo = opts.data.conversationId
      const openConvo = state.conversationId
      if (pushConvo && openConvo) {
        if (openConvo === pushConvo || state.open) return true
      }
      return true
    }

    if (isDedicatedChatPath(client.url)) return true
  }

  return false
}
