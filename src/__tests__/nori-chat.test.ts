/**
 * Unit tests for the owner ↔ Nori 1:1 DM bridge. Prisma, fetch, and env are
 * mocked so these stay unit tests with no network or database.
 */
import { NextRequest } from 'next/server'

const mockPrisma = {
  user: { findMany: jest.fn(), findUnique: jest.fn() },
  chatConversation: { findUnique: jest.fn(), update: jest.fn(), upsert: jest.fn() },
  chatMessage: { findMany: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))

const sendPushToUser = jest.fn()
jest.mock('@/lib/push', () => ({ sendPushToUser: (...args: unknown[]) => sendPushToUser(...args) }))

import {
  DEFAULT_NORI_CHAT_OWNER_EMAIL,
  DEFAULT_NORI_CHAT_USER_EMAIL,
  getNoriChatUsers,
  isDmBetween,
  isNoriChatUserEmail,
  noriChatOwnerEmail,
  noriChatUserEmail,
  shouldNotifyNoriChat,
} from '@/lib/nori-chat'
import { notifyNoriChat, type NoriChatNotification } from '@/lib/nori'
import { GET, POST } from '@/app/api/nori/chat/route'

const OWNER = { id: 'user-owner', email: 'maurice@openline.us', name: 'Maurice' }
const NORI = { id: 'user-nori', email: 'nori@openline.us', name: 'Nori' }
const OTHER = { id: 'user-other', email: 'other@openline.us', name: 'Other' }
const DM_ID = 'convo-owner-nori'
const RESULT_KEY = 'nori-result-test-key'
const WEBHOOK_KEY = 'nori-webhook-secret-key'
const WEBHOOK_URL = 'https://api2.cursor.sh/automations/webhook/bcd4d9ce-c454-531c-a5f9-8168d1e90a33'

const originalEnv = { ...process.env }
const originalFetch = global.fetch

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key]
  }
  Object.assign(process.env, originalEnv)
}

function authReq(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) {
  return new NextRequest(url, {
    method: init?.method,
    body: init?.body,
    headers: { authorization: `Bearer ${RESULT_KEY}`, ...(init?.headers ?? {}) },
  })
}

function dmConvo(over: Partial<{ id: string; isGroup: boolean; user1Id: string | null; user2Id: string | null }> = {}) {
  const user1Id = OWNER.id < NORI.id ? OWNER.id : NORI.id
  const user2Id = OWNER.id < NORI.id ? NORI.id : OWNER.id
  return { id: DM_ID, isGroup: false, user1Id, user2Id, ...over }
}

function chatMessage(over: Record<string, unknown> = {}) {
  return {
    id: 'msg-1',
    conversationId: DM_ID,
    senderId: OWNER.id,
    sender: { id: OWNER.id, name: OWNER.name },
    kind: 'MESSAGE',
    body: 'hello nori',
    fileName: null,
    fileUrl: null,
    fileSize: null,
    fileMimeType: null,
    readAt: null,
    createdAt: new Date('2026-12-28T12:00:00.000Z'),
    ...over,
  }
}

const notification: NoriChatNotification = {
  messageId: 'msg-1',
  conversationId: DM_ID,
  senderId: OWNER.id,
  senderName: OWNER.name,
  body: 'hello nori',
  fileUrl: null,
  fileName: null,
  createdAt: '2026-12-28T12:00:00.000Z',
}

beforeEach(() => {
  jest.clearAllMocks()
  restoreEnv()
  process.env.NORI_RESULT_KEY = RESULT_KEY
  process.env.NORI_WEBHOOK_KEY = WEBHOOK_KEY
  delete process.env.NORI_CHAT_USER_EMAIL
  delete process.env.NORI_CHAT_OWNER_EMAIL
  mockPrisma.user.findMany.mockResolvedValue([OWNER, NORI])
  mockPrisma.user.findUnique.mockResolvedValue({ chatActiveAt: null })
  mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
  mockPrisma.chatConversation.update.mockResolvedValue({})
  mockPrisma.chatConversation.upsert.mockResolvedValue({ id: DM_ID })
  mockPrisma.chatMessage.findMany.mockResolvedValue([])
  mockPrisma.chatMessage.create.mockResolvedValue({
    id: 'msg-reply',
    conversationId: DM_ID,
    senderId: NORI.id,
    body: 'on it',
    createdAt: new Date('2026-12-28T12:01:00.000Z'),
  })
  mockPrisma.chatMessage.updateMany.mockResolvedValue({ count: 2 })
  sendPushToUser.mockResolvedValue({ sent: 1, failed: 0 })
  delete process.env.NEXT_PUBLIC_APP_URL
})

afterEach(() => {
  restoreEnv()
  global.fetch = originalFetch
})

describe('nori-chat email helpers', () => {
  it('uses the default emails when env vars are unset', () => {
    expect(noriChatUserEmail()).toBe(DEFAULT_NORI_CHAT_USER_EMAIL)
    expect(noriChatOwnerEmail()).toBe(DEFAULT_NORI_CHAT_OWNER_EMAIL)
  })

  it('trims and lowercases optional env overrides', () => {
    process.env.NORI_CHAT_USER_EMAIL = '  Bot@OpenLine.US  '
    process.env.NORI_CHAT_OWNER_EMAIL = ' Owner@OpenLine.US '
    expect(noriChatUserEmail()).toBe('bot@openline.us')
    expect(noriChatOwnerEmail()).toBe('owner@openline.us')
  })

  it('treats the Nori chat email as always-online identity', () => {
    expect(isNoriChatUserEmail('nori@openline.us')).toBe(true)
    expect(isNoriChatUserEmail('  Nori@OpenLine.US  ')).toBe(true)
    expect(isNoriChatUserEmail('maurice@openline.us')).toBe(false)
    expect(isNoriChatUserEmail(null)).toBe(false)
  })
})

describe('getNoriChatUsers', () => {
  it('looks up both emails case-insensitively', async () => {
    await expect(getNoriChatUsers()).resolves.toEqual({ owner: OWNER, nori: NORI })
    expect(mockPrisma.user.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { email: { equals: DEFAULT_NORI_CHAT_OWNER_EMAIL, mode: 'insensitive' } },
          { email: { equals: DEFAULT_NORI_CHAT_USER_EMAIL, mode: 'insensitive' } },
        ],
      },
      select: { id: true, email: true, name: true },
    })
  })

  it('returns nulls when both emails resolve to the same user id', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: 'same', email: 'maurice@openline.us', name: 'Maurice' },
      { id: 'same', email: 'nori@openline.us', name: 'Nori' },
    ])
    await expect(getNoriChatUsers()).resolves.toEqual({ owner: null, nori: null })
  })
})

describe('isDmBetween', () => {
  it('matches a 1:1 DM regardless of argument order', () => {
    const convo = dmConvo()
    expect(isDmBetween(convo, OWNER.id, NORI.id)).toBe(true)
    expect(isDmBetween(convo, NORI.id, OWNER.id)).toBe(true)
  })

  it('returns false for group chats even if the pair ids match', () => {
    expect(isDmBetween(dmConvo({ isGroup: true }), OWNER.id, NORI.id)).toBe(false)
  })

  it('returns false for a DM between other users', () => {
    const otherPair = {
      isGroup: false,
      user1Id: OWNER.id < OTHER.id ? OWNER.id : OTHER.id,
      user2Id: OWNER.id < OTHER.id ? OTHER.id : OWNER.id,
    }
    expect(isDmBetween(otherPair, OWNER.id, NORI.id)).toBe(false)
  })
})

describe('shouldNotifyNoriChat', () => {
  it('is true for the owner sending in the owner↔Nori DM', async () => {
    await expect(shouldNotifyNoriChat(OWNER.id, DM_ID)).resolves.toBe(true)
  })

  it('is false when Nori sends in the same DM', async () => {
    await expect(shouldNotifyNoriChat(NORI.id, DM_ID)).resolves.toBe(false)
    expect(mockPrisma.chatConversation.findUnique).not.toHaveBeenCalled()
  })

  it('is false for a group chat', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo({ isGroup: true }))
    await expect(shouldNotifyNoriChat(OWNER.id, 'convo-group')).resolves.toBe(false)
  })

  it("is false for the owner's DM with someone else", async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue({
      isGroup: false,
      user1Id: OWNER.id < OTHER.id ? OWNER.id : OTHER.id,
      user2Id: OWNER.id < OTHER.id ? OTHER.id : OWNER.id,
    })
    await expect(shouldNotifyNoriChat(OWNER.id, 'convo-other')).resolves.toBe(false)
  })

  it('is false when either chat user is missing', async () => {
    mockPrisma.user.findMany.mockResolvedValue([OWNER])
    await expect(shouldNotifyNoriChat(OWNER.id, DM_ID)).resolves.toBe(false)
  })
})

describe('notifyNoriChat', () => {
  it('POSTs a chat_message payload with the webhook key', async () => {
    const fetchMock = jest.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }))
    global.fetch = fetchMock as unknown as typeof fetch

    await expect(notifyNoriChat(notification)).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const url = fetchMock.mock.calls[0][0]
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(url).toBe(WEBHOOK_URL)
    expect(init.method).toBe('POST')
    expect(init.cache).toBe('no-store')
    expect(init.headers).toEqual({
      Authorization: `Bearer ${WEBHOOK_KEY}`,
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(init.body))).toEqual({ action: 'chat_message', ...notification })
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('logs and returns when NORI_WEBHOOK_KEY is missing', async () => {
    delete process.env.NORI_WEBHOOK_KEY
    const fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    await expect(notifyNoriChat(notification)).resolves.toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('does not throw on a non-2xx webhook response', async () => {
    global.fetch = jest.fn(async () => new Response('upstream failed', { status: 502 })) as unknown as typeof fetch
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    await expect(notifyNoriChat(notification)).resolves.toBeUndefined()
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('502')
    errorSpy.mockRestore()
  })

  it('does not throw on a network error', async () => {
    global.fetch = jest.fn(async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    await expect(notifyNoriChat(notification)).resolves.toBeUndefined()
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('redacts the webhook key from logged error and response snippets', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    global.fetch = jest.fn(async () => new Response(`denied ${WEBHOOK_KEY}`, { status: 401 })) as unknown as typeof fetch
    await notifyNoriChat(notification)

    global.fetch = jest.fn(async () => { throw new Error(`connect failed ${WEBHOOK_KEY}`) }) as unknown as typeof fetch
    await notifyNoriChat(notification)

    const logged = errorSpy.mock.calls.flat().map(String).join('\n')
    expect(logged).not.toContain(WEBHOOK_KEY)
    expect(logged).toContain('[redacted]')
    errorSpy.mockRestore()
  })
})

describe('GET /api/nori/chat', () => {
  it('rejects missing or invalid Bearer auth', async () => {
    const unauth = await GET(new NextRequest('http://localhost/api/nori/chat'))
    expect(unauth.status).toBe(401)

    const bad = await GET(new NextRequest('http://localhost/api/nori/chat', {
      headers: { authorization: 'Bearer wrong-key' },
    }))
    expect(bad.status).toBe(401)
  })

  it('rejects an invalid limit or after', async () => {
    const badLimit = await GET(authReq('http://localhost/api/nori/chat?limit=0'))
    expect(badLimit.status).toBe(400)

    const badAfter = await GET(authReq('http://localhost/api/nori/chat?after=not-a-date'))
    expect(badAfter.status).toBe(400)
  })

  it('returns 404 when a chat user is missing', async () => {
    mockPrisma.user.findMany.mockResolvedValue([OWNER])
    const res = await GET(authReq('http://localhost/api/nori/chat'))
    expect(res.status).toBe(404)
    await expect(res.json()).resolves.toMatchObject({ ok: false })
  })

  it('returns an empty list when the DM does not exist yet', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(null)
    const res = await GET(authReq('http://localhost/api/nori/chat'))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ ok: true, conversationId: null, messages: [] })
    expect(mockPrisma.chatConversation.upsert).not.toHaveBeenCalled()
  })

  it('returns latest messages oldest→newest', async () => {
    const newer = chatMessage({
      id: 'msg-2',
      senderId: NORI.id,
      sender: { id: NORI.id, name: NORI.name },
      body: 'reply',
      createdAt: new Date('2026-12-28T12:01:00.000Z'),
    })
    const older = chatMessage()
    mockPrisma.chatMessage.findMany.mockResolvedValue([newer, older])

    const res = await GET(authReq('http://localhost/api/nori/chat?limit=20'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.conversationId).toBe(DM_ID)
    expect(body.ownerUser).toEqual(OWNER)
    expect(body.noriUser).toEqual(NORI)
    expect(body.messages.map((m: { id: string }) => m.id)).toEqual(['msg-1', 'msg-2'])
    expect(body.messages[0].fromOwner).toBe(true)
    expect(body.messages[1].fromOwner).toBe(false)
    expect(mockPrisma.chatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { conversationId: DM_ID },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }))
  })

  it('returns messages after the given timestamp in ascending order', async () => {
    mockPrisma.chatMessage.findMany.mockResolvedValue([
      chatMessage({ id: 'msg-2', createdAt: new Date('2026-12-28T12:01:00.000Z') }),
    ])
    const after = '2026-12-28T12:00:00.000Z'
    const res = await GET(authReq(`http://localhost/api/nori/chat?after=${encodeURIComponent(after)}&limit=10`))
    expect(res.status).toBe(200)
    expect(mockPrisma.chatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { conversationId: DM_ID, createdAt: { gt: new Date(after) } },
      orderBy: { createdAt: 'asc' },
      take: 10,
    }))
  })
})

describe('POST /api/nori/chat', () => {
  it('rejects missing Bearer auth', async () => {
    const res = await POST(new NextRequest('http://localhost/api/nori/chat', {
      method: 'POST',
      body: JSON.stringify({ body: 'hi' }),
    }))
    expect(res.status).toBe(401)
  })

  it('rejects an empty body or a non-boolean markRead', async () => {
    const empty = await POST(authReq('http://localhost/api/nori/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: '   ' }),
    }))
    expect(empty.status).toBe(400)

    const badFlag = await POST(authReq('http://localhost/api/nori/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'hi', markRead: 'yes' }),
    }))
    expect(badFlag.status).toBe(400)
  })

  it('returns 404 when a chat user is missing', async () => {
    mockPrisma.user.findMany.mockResolvedValue([NORI])
    const res = await POST(authReq('http://localhost/api/nori/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'hi' }),
    }))
    expect(res.status).toBe(404)
  })

  it('creates a Nori reply and marks unread owner messages read by default', async () => {
    const res = await POST(authReq('http://localhost/api/nori/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: '  on it  ' }),
    }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      message: {
        id: 'msg-reply',
        conversationId: DM_ID,
        senderId: NORI.id,
        body: 'on it',
        createdAt: '2026-12-28T12:01:00.000Z',
      },
      markedRead: 2,
    })
    expect(mockPrisma.chatConversation.upsert).toHaveBeenCalled()
    expect(mockPrisma.chatMessage.create).toHaveBeenCalledWith({
      data: { conversationId: DM_ID, senderId: NORI.id, kind: 'MESSAGE', body: 'on it' },
    })
    expect(mockPrisma.chatConversation.update).toHaveBeenCalledWith({
      where: { id: DM_ID },
      data: { lastMessageAt: expect.any(Date) },
    })
    expect(mockPrisma.chatMessage.updateMany).toHaveBeenCalledWith({
      where: { conversationId: DM_ID, senderId: OWNER.id, readAt: null },
      data: { readAt: expect.any(Date) },
    })
    expect(sendPushToUser).toHaveBeenCalledWith(OWNER.id, {
      title: 'Nori',
      body: 'on it',
      url: 'https://openlinemobility.vercel.app',
      tag: `olm-chat-${DM_ID}`,
      kind: 'chat',
      conversationId: DM_ID,
    })
  })

  it('sends a Web Push to the owner and still returns 200 if push throws', async () => {
    sendPushToUser.mockRejectedValue(new Error('push service down'))
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = await POST(authReq('http://localhost/api/nori/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'still delivered' }),
    }))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, markedRead: 2 })
    expect(sendPushToUser).toHaveBeenCalledWith(OWNER.id, expect.objectContaining({
      title: 'Nori',
      body: 'still delivered',
      tag: `olm-chat-${DM_ID}`,
    }))
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('skips marking owner messages read when markRead is false', async () => {
    const res = await POST(authReq('http://localhost/api/nori/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'later', markRead: false }),
    }))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true, markedRead: 0 })
    expect(mockPrisma.chatMessage.updateMany).not.toHaveBeenCalled()
  })
})
