/**
 * Chat Web Push suppression: hide chat notifications when a visible window
 * already has chat open; still fire when backgrounded/closed or chat is closed;
 * never suppress urgent nudges.
 */
import {
  isChatPush,
  isDedicatedChatPath,
  shouldSuppressChatPush,
} from '@/lib/chat-push-suppress'

const chatPush = { kind: 'chat', tag: 'olm-chat-convo-1', conversationId: 'convo-1' }
const nudgePush = { tag: 'olm-nudge', kind: 'nudge' }

const visibleChatClient = {
  id: 'client-1',
  url: 'https://openlinemobility.vercel.app/dashboard',
  visibilityState: 'visible',
}
const hiddenClient = { ...visibleChatClient, visibilityState: 'hidden' }
const mobileChatClient = {
  id: 'client-m',
  url: 'https://openlinemobility.vercel.app/m/chat',
  visibilityState: 'visible',
}

describe('isChatPush / isDedicatedChatPath', () => {
  it('detects chat payloads by kind or olm-chat- tag', () => {
    expect(isChatPush({ kind: 'chat' })).toBe(true)
    expect(isChatPush({ tag: 'olm-chat-abc' })).toBe(true)
    expect(isChatPush({ tag: 'olm-nudge' })).toBe(false)
  })

  it('recognizes dedicated chat routes', () => {
    expect(isDedicatedChatPath('https://example.test/m/chat')).toBe(true)
    expect(isDedicatedChatPath('https://example.test/chat')).toBe(true)
    expect(isDedicatedChatPath('https://example.test/dashboard')).toBe(false)
  })
})

describe('shouldSuppressChatPush', () => {
  it('suppresses when a visible client has chat open', () => {
    expect(shouldSuppressChatPush({
      data: chatPush,
      clients: [visibleChatClient],
      tracked: { 'client-1': { open: true, conversationId: 'convo-1' } },
    })).toBe(true)
  })

  it('suppresses when chat is open even if the conversation ids differ', () => {
    expect(shouldSuppressChatPush({
      data: chatPush,
      clients: [visibleChatClient],
      tracked: { 'client-1': { open: true, conversationId: 'other-convo' } },
    })).toBe(true)
  })

  it('suppresses via the /m/chat URL fallback when the SW has no tracked state', () => {
    expect(shouldSuppressChatPush({
      data: chatPush,
      clients: [mobileChatClient],
      tracked: {},
    })).toBe(true)
  })

  it('still fires when the tab is backgrounded', () => {
    expect(shouldSuppressChatPush({
      data: chatPush,
      clients: [hiddenClient],
      tracked: { 'client-1': { open: true, conversationId: 'convo-1' } },
    })).toBe(false)
  })

  it('still fires when there are no window clients (app closed)', () => {
    expect(shouldSuppressChatPush({
      data: chatPush,
      clients: [],
      tracked: {},
    })).toBe(false)
  })

  it('still fires when the chat widget is closed', () => {
    expect(shouldSuppressChatPush({
      data: chatPush,
      clients: [visibleChatClient],
      tracked: { 'client-1': { open: false, conversationId: null } },
    })).toBe(false)
  })

  it('never suppresses nudges, even with chat open', () => {
    expect(shouldSuppressChatPush({
      data: nudgePush,
      clients: [visibleChatClient, mobileChatClient],
      tracked: { 'client-1': { open: true, conversationId: 'convo-1' } },
    })).toBe(false)
  })
})
