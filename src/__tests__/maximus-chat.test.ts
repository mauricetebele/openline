/**
 * Maximus 1:1 Team Chat bridge: Bearer auth, DM-only scope, GET/POST
 * /api/maximus/chat, and Murray → Maximus webhook dispatch with HMAC.
 */
import { createHmac } from 'crypto'
import { NextRequest } from 'next/server'

const MURRAY = { id: 'user-a-murray', email: 'maurice@openline.us', name: 'Murray' }
const MAXIMUS = { id: 'user-b-maximus', email: 'Maximus@Openline.us', name: 'Maximus' }
const OTHER = { id: 'user-c-other', email: 'alex@openline.us', name: 'Alex' }
const DM_ID = 'dm-murray-maximus'
const GROUP_ID = 'group-ops'
const OTHER_DM_ID = 'dm-murray-alex'
const AUTH_KEY = 'test-maximus-cs-beta-key'

const mockPrisma = {
  user: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
  chatConversation: { findUnique: jest.fn(), update: jest.fn(), upsert: jest.fn() },
  chatMessage: { findMany: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
  chatParticipant: { upsert: jest.fn() },
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/get-auth-user', () => ({ getAuthUser: jest.fn() }))

import { getAuthUser } from '@/lib/get-auth-user'
import { GET as getMaximusChat, POST as postMaximusChat } from '@/app/api/maximus/chat/route'
import { POST as postChatMessage } from '@/app/api/chat/messages/route'
import { middleware } from '@/middleware'
import {
  MAXIMUS_CHAT_WEBHOOK_EVENT,
  signMaximusChatBody,
} from '@/lib/maximus-chat'
import { normalizePair } from '@/lib/chat'

const getAuthUserMock = getAuthUser as jest.MockedFunction<typeof getAuthUser>

function bearerReq(url: string, init?: { method?: string; body?: unknown; token?: string | null }) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (init?.token !== null) {
    headers.Authorization = `Bearer ${init?.token ?? AUTH_KEY}`
  }
  return new NextRequest(url, {
    method: init?.method ?? 'GET',
    headers,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
}

function mockPairLookup() {
  mockPrisma.user.findFirst.mockImplementation(async ({ where }: { where: { email: { equals: string } } }) => {
    const email = where.email.equals.toLowerCase()
    if (email === MURRAY.email) return MURRAY
    if (email === MAXIMUS.email.toLowerCase()) return MAXIMUS
    return null
  })
}

function dmConvo(id = DM_ID) {
  const { user1Id, user2Id } = normalizePair(MURRAY.id, MAXIMUS.id)
  return { id, isGroup: false, user1Id, user2Id }
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env.MAXIMUS_CS_BETA_KEY = AUTH_KEY
  delete process.env.MAXIMUS_CHAT_WEBHOOK_URL
  delete process.env.MAXIMUS_CHAT_WEBHOOK_SECRET
  mockPairLookup()
  mockPrisma.user.findMany.mockResolvedValue([])
  mockPrisma.chatConversation.update.mockResolvedValue({})
  mockPrisma.chatMessage.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.chatParticipant.upsert.mockResolvedValue({})
  mockPrisma.chatConversation.upsert.mockResolvedValue({ id: DM_ID })
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('middleware PUBLIC_PATHS', () => {
  it('lets unauthenticated /api/maximus/chat through instead of redirecting to login', () => {
    const res = middleware(new NextRequest('http://localhost/api/maximus/chat'))
    expect(res.status).toBe(200)
    expect(res.headers.get('location')).toBeNull()
  })
})

describe('GET /api/maximus/chat', () => {
  it('rejects a missing or wrong Bearer token', async () => {
    const missing = await getMaximusChat(bearerReq('http://localhost/api/maximus/chat', { token: null }))
    expect(missing.status).toBe(401)

    const wrong = await getMaximusChat(bearerReq('http://localhost/api/maximus/chat', { token: 'nope' }))
    expect(wrong.status).toBe(401)
    expect(mockPrisma.user.findFirst).not.toHaveBeenCalled()
  })

  it('returns an empty thread when the 1:1 DM does not exist yet', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(null)
    const res = await getMaximusChat(bearerReq('http://localhost/api/maximus/chat'))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({
      threadId: null,
      participants: [
        { id: MURRAY.id, email: MURRAY.email, name: MURRAY.name },
        { id: MAXIMUS.id, email: MAXIMUS.email, name: MAXIMUS.name },
      ],
      messages: [],
    })
  })

  it('returns DM messages oldest-to-newest and clamps limit', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
    const older = new Date('2026-12-28T10:00:00.000Z')
    const newer = new Date('2026-12-28T10:01:00.000Z')
    mockPrisma.chatMessage.findMany.mockResolvedValue([
      { id: 'm2', body: 'later', senderId: MAXIMUS.id, createdAt: newer, sender: { email: MAXIMUS.email, name: MAXIMUS.name } },
      { id: 'm1', body: 'first', senderId: MURRAY.id, createdAt: older, sender: { email: MURRAY.email, name: MURRAY.name } },
    ])

    const res = await getMaximusChat(bearerReq('http://localhost/api/maximus/chat?limit=999'))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.threadId).toBe(DM_ID)
    expect(json.messages.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2'])
    expect(json.messages[0]).toEqual({
      id: 'm1',
      body: 'first',
      senderId: MURRAY.id,
      senderEmail: MURRAY.email,
      senderName: MURRAY.name,
      createdAt: older.toISOString(),
    })
    expect(mockPrisma.chatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }))
  })

  it('rejects a group chat threadId', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue({
      id: GROUP_ID, isGroup: true, user1Id: null, user2Id: null,
    })
    const res = await getMaximusChat(bearerReq(`http://localhost/api/maximus/chat?threadId=${GROUP_ID}`))
    expect(res.status).toBe(403)
    expect(mockPrisma.chatMessage.findMany).not.toHaveBeenCalled()
  })

  it("rejects another user's DM threadId", async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue({
      id: OTHER_DM_ID, isGroup: false, user1Id: MURRAY.id, user2Id: OTHER.id,
    })
    const res = await getMaximusChat(bearerReq(`http://localhost/api/maximus/chat?threadId=${OTHER_DM_ID}`))
    expect(res.status).toBe(403)
  })

  it('returns 404 when threadId does not exist', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(null)
    const res = await getMaximusChat(bearerReq('http://localhost/api/maximus/chat?threadId=missing'))
    expect(res.status).toBe(404)
  })
})

describe('POST /api/maximus/chat', () => {
  it('rejects a missing Bearer token', async () => {
    const res = await postMaximusChat(bearerReq('http://localhost/api/maximus/chat', {
      method: 'POST', token: null, body: { body: 'hello' },
    }))
    expect(res.status).toBe(401)
  })

  it('rejects an empty body', async () => {
    const res = await postMaximusChat(bearerReq('http://localhost/api/maximus/chat', {
      method: 'POST', body: { body: '   ' },
    }))
    expect(res.status).toBe(400)
    expect(mockPrisma.chatMessage.create).not.toHaveBeenCalled()
  })

  it('creates the 1:1 DM if needed and posts as Maximus without firing the webhook', async () => {
    process.env.MAXIMUS_CHAT_WEBHOOK_URL = 'https://example.test/maximus-chat'
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    mockPrisma.chatConversation.findUnique.mockResolvedValue(null)
    const createdAt = new Date('2026-12-28T11:00:00.000Z')
    mockPrisma.chatMessage.create.mockResolvedValue({
      id: 'msg-maximus-1',
      body: 'On it.',
      senderId: MAXIMUS.id,
      createdAt,
      sender: { email: MAXIMUS.email, name: MAXIMUS.name },
    })

    const res = await postMaximusChat(bearerReq('http://localhost/api/maximus/chat', {
      method: 'POST', body: { body: '  On it.  ' },
    }))
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.threadId).toBe(DM_ID)
    expect(json.message).toMatchObject({
      id: 'msg-maximus-1',
      body: 'On it.',
      senderId: MAXIMUS.id,
      senderEmail: MAXIMUS.email,
      senderName: MAXIMUS.name,
    })
    expect(mockPrisma.chatConversation.upsert).toHaveBeenCalled()
    expect(mockPrisma.chatMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ senderId: MAXIMUS.id, body: 'On it.', conversationId: DM_ID }),
    }))
    expect(mockPrisma.chatConversation.update).toHaveBeenCalledWith({
      where: { id: DM_ID },
      data: { lastMessageAt: expect.any(Date) },
    })
    expect(mockPrisma.chatMessage.updateMany).toHaveBeenCalled()
    expect(mockPrisma.chatParticipant.upsert).toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('skips mark-read when markRead is false', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
    mockPrisma.chatMessage.create.mockResolvedValue({
      id: 'msg-maximus-2',
      body: 'Noted.',
      senderId: MAXIMUS.id,
      createdAt: new Date('2026-12-28T11:05:00.000Z'),
      sender: { email: MAXIMUS.email, name: MAXIMUS.name },
    })
    const res = await postMaximusChat(bearerReq('http://localhost/api/maximus/chat', {
      method: 'POST', body: { threadId: DM_ID, body: 'Noted.', markRead: false },
    }))
    expect(res.status).toBe(201)
    expect(mockPrisma.chatMessage.updateMany).not.toHaveBeenCalled()
    expect(mockPrisma.chatParticipant.upsert).not.toHaveBeenCalled()
  })

  it('rejects posting into a group chat', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue({
      id: GROUP_ID, isGroup: true, user1Id: null, user2Id: null,
    })
    const res = await postMaximusChat(bearerReq('http://localhost/api/maximus/chat', {
      method: 'POST', body: { threadId: GROUP_ID, body: 'hello group' },
    }))
    expect(res.status).toBe(403)
    expect(mockPrisma.chatMessage.create).not.toHaveBeenCalled()
  })
})

describe('POST /api/chat/messages Maximus webhook', () => {
  const createdAt = new Date('2026-12-28T12:00:00.000Z')

  function murrayAuth() {
    getAuthUserMock.mockResolvedValue({
      uid: 'fb-murray',
      email: 'Maurice@Openline.us',
      dbId: MURRAY.id,
      role: 'ADMIN',
      secondaryRoles: [],
      name: MURRAY.name,
      canAccessOli: true,
      canAccessMail: true,
      canViewPurchaseOrders: true,
      vendorId: null,
    })
  }

  function maximusAuth() {
    getAuthUserMock.mockResolvedValue({
      uid: 'fb-maximus',
      email: MAXIMUS.email,
      dbId: MAXIMUS.id,
      role: 'EMPLOYEE',
      secondaryRoles: [],
      name: MAXIMUS.name,
      canAccessOli: false,
      canAccessMail: true,
      canViewPurchaseOrders: false,
      vendorId: null,
    })
  }

  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: MAXIMUS.id })
    mockPrisma.chatMessage.create.mockResolvedValue({
      id: 'msg-dm-1',
      body: 'Need a CS recap',
      senderId: MURRAY.id,
      createdAt,
      fileName: null,
      fileUrl: null,
      fileSize: null,
      fileMimeType: null,
    })
  })

  it('dispatches a signed webhook when Murray DMs Maximus', async () => {
    murrayAuth()
    process.env.MAXIMUS_CHAT_WEBHOOK_URL = 'https://example.test/maximus-chat'
    process.env.MAXIMUS_CHAT_WEBHOOK_SECRET = 'chat-webhook-secret'
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())

    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      const rawBody = String(init?.body)
      const payload = JSON.parse(rawBody)
      expect(payload).toEqual({
        event: MAXIMUS_CHAT_WEBHOOK_EVENT,
        threadId: DM_ID,
        messageId: 'msg-dm-1',
        senderEmail: MURRAY.email,
        senderName: MURRAY.name,
        recipientEmail: 'maximus@openline.us',
        body: 'Need a CS recap',
        createdAt: createdAt.toISOString(),
      })
      const headers = init?.headers as Record<string, string>
      expect(headers['Content-Type']).toBe('application/json')
      const signature = headers['X-Maximus-Signature']
      expect(signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/)
      const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(signature)!
      const expected = createHmac('sha256', 'chat-webhook-secret')
        .update(`${match[1]}.${rawBody}`)
        .digest('hex')
      expect(match[2]).toBe(expected)
      expect(signature).toBe(signMaximusChatBody('chat-webhook-secret', rawBody, Number(match[1]) * 1000))
      return new Response('{}', { status: 202 })
    })

    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: MAXIMUS.id, body: 'Need a CS recap' }),
    }))
    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe('https://example.test/maximus-chat')
  })

  it('does not dispatch when Maximus messages Murray (loop prevention)', async () => {
    maximusAuth()
    process.env.MAXIMUS_CHAT_WEBHOOK_URL = 'https://example.test/maximus-chat'
    mockPrisma.user.findUnique.mockResolvedValue({ id: MURRAY.id })
    mockPrisma.chatMessage.create.mockResolvedValue({
      id: 'msg-dm-2',
      body: 'Here is the recap',
      senderId: MAXIMUS.id,
      createdAt,
      fileName: null, fileUrl: null, fileSize: null, fileMimeType: null,
    })
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: MURRAY.id, body: 'Here is the recap' }),
    }))
    expect(res.status).toBe(200)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('does not dispatch for a group chat or another DM', async () => {
    murrayAuth()
    process.env.MAXIMUS_CHAT_WEBHOOK_URL = 'https://example.test/maximus-chat'
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    mockPrisma.chatConversation.findUnique
      .mockResolvedValueOnce({
        id: GROUP_ID, isGroup: true, title: 'Ops', user1Id: null, user2Id: null,
        participants: [{ lastReadAt: null }],
      })
      .mockResolvedValueOnce({
        id: GROUP_ID, isGroup: true, title: 'Ops', user1Id: null, user2Id: null,
        participants: [{ userId: MURRAY.id }, { userId: OTHER.id }],
      })
      .mockResolvedValueOnce({
        id: GROUP_ID, isGroup: true, user1Id: null, user2Id: null,
      })

    const groupRes = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: GROUP_ID, body: 'standup' }),
    }))
    expect(groupRes.status).toBe(200)
    expect(fetchSpy).not.toHaveBeenCalled()

    mockPrisma.user.findUnique.mockResolvedValue({ id: OTHER.id })
    mockPrisma.chatConversation.upsert.mockResolvedValue({ id: OTHER_DM_ID })
    mockPrisma.chatConversation.findUnique.mockResolvedValue({
      id: OTHER_DM_ID, isGroup: false, user1Id: MURRAY.id, user2Id: OTHER.id,
    })
    const otherRes = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: OTHER.id, body: 'hey alex' }),
    }))
    expect(otherRes.status).toBe(200)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('still returns the chat message when the webhook fails', async () => {
    murrayAuth()
    process.env.MAXIMUS_CHAT_WEBHOOK_URL = 'https://example.test/maximus-chat'
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('network down'))
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: MAXIMUS.id, body: 'Need a CS recap' }),
    }))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ id: 'msg-dm-1', body: 'Need a CS recap' })
    expect(errorSpy).toHaveBeenCalled()
  })

  it('is a no-op when MAXIMUS_CHAT_WEBHOOK_URL is unset', async () => {
    murrayAuth()
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: MAXIMUS.id, body: 'Need a CS recap' }),
    }))
    expect(res.status).toBe(200)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('signMaximusChatBody', () => {
  it('matches the exact X-Maximus-Signature t=<unix>,v1=<hex> format', () => {
    const rawBody = '{"event":"openline.chat.dm"}'
    const nowMs = 1_767_000_000_000
    const header = signMaximusChatBody('chat-webhook-secret', rawBody, nowMs)
    const t = Math.floor(nowMs / 1000)
    const v1 = createHmac('sha256', 'chat-webhook-secret').update(`${t}.${rawBody}`).digest('hex')
    expect(header).toBe(`t=${t},v1=${v1}`)
  })
})
