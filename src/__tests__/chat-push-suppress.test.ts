/**
 * Server-side chat Web Push suppression via User.chatActiveAt.
 * Presence endpoint sets/clears the heartbeat; chat message senders skip
 * push when the recipient's chatActiveAt is fresh (< 20s).
 */
import { NextRequest } from 'next/server'

const ME = {
  uid: 'fb-me',
  email: 'maurice@openline.us',
  dbId: 'user-me',
  role: 'ADMIN',
  secondaryRoles: [] as string[],
  name: 'Maurice',
  canAccessOli: true,
  canAccessMail: true,
  canViewPurchaseOrders: true,
  vendorId: null,
}
const OTHER = { id: 'user-other', email: 'alex@openline.us', name: 'Alex' }
const NORI = { id: 'user-nori', email: 'nori@openline.us', name: 'Nori' }
const OWNER = { id: 'user-owner', email: 'maurice@openline.us', name: 'Maurice' }
const DM_ID = 'convo-dm'
const NORI_DM_ID = 'convo-owner-nori'
const RESULT_KEY = 'nori-result-test-key'

const mockPrisma = {
  user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  chatConversation: { findUnique: jest.fn(), update: jest.fn(), upsert: jest.fn() },
  chatMessage: { create: jest.fn(), updateMany: jest.fn() },
}

const sendPushToUser = jest.fn()
const getAuthUser = jest.fn()

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/push', () => ({ sendPushToUser: (...args: unknown[]) => sendPushToUser(...args) }))
jest.mock('@/lib/get-auth-user', () => ({ getAuthUser: (...args: unknown[]) => getAuthUser(...args) }))
jest.mock('@/lib/nori', () => ({ notifyNoriChat: jest.fn() }))
jest.mock('@/lib/nori-chat', () => {
  const actual = jest.requireActual('@/lib/nori-chat') as typeof import('@/lib/nori-chat')
  return { ...actual, shouldNotifyNoriChat: jest.fn(async () => false) }
})
jest.mock('@/lib/maximus-chat', () => ({ maybeDispatchMaximusChatWebhook: jest.fn(async () => {}) }))

import { POST as postPresence } from '@/app/api/chat/presence/route'
import { POST as postChatMessage } from '@/app/api/chat/messages/route'
import { POST as postNoriChat } from '@/app/api/nori/chat/route'
import { CHAT_ACTIVE_WINDOW_MS, isChatActiveNow } from '@/lib/chat-active'

function presenceReq(body: unknown) {
  return new NextRequest('http://localhost/api/chat/presence', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function chatMessageReq() {
  return new NextRequest('http://localhost/api/chat/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toUserId: OTHER.id, body: 'hello there' }),
  })
}

function noriReq(body: string) {
  return new NextRequest('http://localhost/api/nori/chat', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${RESULT_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ body }),
  })
}

function dmConvo() {
  return {
    id: DM_ID,
    isGroup: false,
    title: null,
    user1Id: ME.dbId,
    user2Id: OTHER.id,
    participants: [],
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env.NORI_RESULT_KEY = RESULT_KEY
  delete process.env.NEXT_PUBLIC_APP_URL
  delete process.env.NORI_CHAT_USER_EMAIL
  delete process.env.NORI_CHAT_OWNER_EMAIL
  getAuthUser.mockResolvedValue(ME)
  sendPushToUser.mockResolvedValue({ sent: 1, failed: 0 })
  mockPrisma.user.update.mockResolvedValue({})
  mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    if (where.id === OTHER.id) return { id: OTHER.id, chatActiveAt: null }
    if (where.id === OWNER.id) return { id: OWNER.id, chatActiveAt: null }
    return { id: where.id, chatActiveAt: null }
  })
  mockPrisma.user.findFirst.mockResolvedValue({ id: NORI.id })
  mockPrisma.user.findMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] }; OR?: unknown } }) => {
    if (args?.where?.OR) return [OWNER, NORI]
    const ids = args?.where?.id?.in ?? []
    return ids.map(id => ({ id, chatActiveAt: null }))
  })
  mockPrisma.chatConversation.upsert.mockResolvedValue({ id: DM_ID })
  mockPrisma.chatConversation.update.mockResolvedValue({})
  mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
  mockPrisma.chatMessage.create.mockResolvedValue({
    id: 'msg-1',
    body: 'hello there',
    senderId: ME.dbId,
    createdAt: new Date('2026-12-28T12:00:00.000Z'),
    fileName: null,
    fileUrl: null,
    fileSize: null,
    fileMimeType: null,
  })
  mockPrisma.chatMessage.updateMany.mockResolvedValue({ count: 0 })
})

describe('isChatActiveNow', () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z')

  it('is false when chatActiveAt is null', () => {
    expect(isChatActiveNow(null, now)).toBe(false)
    expect(isChatActiveNow(undefined, now)).toBe(false)
  })

  it('is true when chatActiveAt is within the last 20 seconds', () => {
    expect(isChatActiveNow(new Date(now - 1), now)).toBe(true)
    expect(isChatActiveNow(new Date(now - (CHAT_ACTIVE_WINDOW_MS - 1)), now)).toBe(true)
  })

  it('is false when chatActiveAt is 20 seconds old or older', () => {
    expect(isChatActiveNow(new Date(now - CHAT_ACTIVE_WINDOW_MS), now)).toBe(false)
    expect(isChatActiveNow(new Date(now - CHAT_ACTIVE_WINDOW_MS - 1), now)).toBe(false)
  })
})

describe('POST /api/chat/presence', () => {
  it('sets chatActiveAt when active is true', async () => {
    const before = Date.now()
    const res = await postPresence(presenceReq({ active: true }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.active).toBe(true)
    expect(typeof body.chatActiveAt).toBe('string')
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: ME.dbId },
      data: { chatActiveAt: expect.any(Date) },
    })
    const written = mockPrisma.user.update.mock.calls[0][0].data.chatActiveAt as Date
    expect(written.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('clears chatActiveAt when active is false', async () => {
    const res = await postPresence(presenceReq({ active: false }))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, active: false, chatActiveAt: null })
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: ME.dbId },
      data: { chatActiveAt: null },
    })
  })

  it('rejects a missing or non-boolean active flag', async () => {
    const missing = await postPresence(presenceReq({}))
    expect(missing.status).toBe(400)
    const bad = await postPresence(presenceReq({ active: 'yes' }))
    expect(bad.status).toBe(400)
    expect(mockPrisma.user.update).not.toHaveBeenCalled()
  })

  it('rejects unauthenticated callers', async () => {
    getAuthUser.mockResolvedValue(null)
    const res = await postPresence(presenceReq({ active: true }))
    expect(res.status).toBe(401)
    expect(mockPrisma.user.update).not.toHaveBeenCalled()
  })
})

describe('POST /api/chat/messages push suppression', () => {
  it('skips Web Push when the recipient chatActiveAt is fresh', async () => {
    mockPrisma.user.findMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] } } }) => {
      const ids = args?.where?.id?.in ?? []
      return ids.map(id => ({ id, chatActiveAt: new Date() }))
    })

    const res = await postChatMessage(chatMessageReq())
    expect(res.status).toBe(200)
    expect(sendPushToUser).not.toHaveBeenCalled()
  })

  it('sends Web Push when the recipient chatActiveAt is null', async () => {
    const res = await postChatMessage(chatMessageReq())
    expect(res.status).toBe(200)
    expect(sendPushToUser).toHaveBeenCalledTimes(1)
    expect(sendPushToUser).toHaveBeenCalledWith(OTHER.id, expect.objectContaining({
      tag: `olm-chat-${DM_ID}`,
      kind: 'chat',
    }))
  })

  it('sends Web Push when the recipient chatActiveAt is stale (>= 20s)', async () => {
    mockPrisma.user.findMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] } } }) => {
      const ids = args?.where?.id?.in ?? []
      return ids.map(id => ({ id, chatActiveAt: new Date(Date.now() - CHAT_ACTIVE_WINDOW_MS - 1) }))
    })

    const res = await postChatMessage(chatMessageReq())
    expect(res.status).toBe(200)
    expect(sendPushToUser).toHaveBeenCalledTimes(1)
    expect(sendPushToUser).toHaveBeenCalledWith(OTHER.id, expect.any(Object))
  })
})

describe('POST /api/nori/chat push suppression', () => {
  beforeEach(() => {
    mockPrisma.chatConversation.upsert.mockResolvedValue({ id: NORI_DM_ID })
    mockPrisma.chatMessage.create.mockResolvedValue({
      id: 'msg-reply',
      conversationId: NORI_DM_ID,
      senderId: NORI.id,
      body: 'on it',
      createdAt: new Date('2026-12-28T12:01:00.000Z'),
    })
  })

  it('skips Web Push when the owner chatActiveAt is fresh', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ chatActiveAt: new Date() })

    const res = await postNoriChat(noriReq('on it'))
    expect(res.status).toBe(200)
    expect(sendPushToUser).not.toHaveBeenCalled()
  })

  it('sends Web Push when the owner chatActiveAt is null', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ chatActiveAt: null })

    const res = await postNoriChat(noriReq('on it'))
    expect(res.status).toBe(200)
    expect(sendPushToUser).toHaveBeenCalledWith(OWNER.id, expect.objectContaining({
      title: 'Nori',
      body: 'on it',
      tag: `olm-chat-${NORI_DM_ID}`,
    }))
  })

  it('sends Web Push when the owner chatActiveAt is stale (>= 20s)', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      chatActiveAt: new Date(Date.now() - CHAT_ACTIVE_WINDOW_MS - 1),
    })

    const res = await postNoriChat(noriReq('still away'))
    expect(res.status).toBe(200)
    expect(sendPushToUser).toHaveBeenCalledWith(OWNER.id, expect.objectContaining({
      body: 'still away',
    }))
  })
})
