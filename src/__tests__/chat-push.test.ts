/**
 * Chat Web Push: preview formatting, DM/group fan-out from POST /api/chat/messages,
 * and Nori always-online presence on GET /api/chat/users.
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
const MEMBER = { id: 'user-member', email: 'sam@openline.us', name: 'Sam' }
const DM_ID = 'convo-dm'
const GROUP_ID = 'convo-group'

const mockPrisma = {
  user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  chatConversation: { findUnique: jest.fn(), update: jest.fn(), upsert: jest.fn() },
  chatMessage: { create: jest.fn(), groupBy: jest.fn(), count: jest.fn() },
  chatParticipant: { findMany: jest.fn() },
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
jest.mock('@vercel/blob', () => ({
  put: jest.fn(async () => ({ url: 'https://blob.test/chat-file' })),
}))

import { formatChatPushPreview, chatAppUrl } from '@/lib/chat-push'
import { POST as postChatMessage } from '@/app/api/chat/messages/route'
import { GET as getChatUsers } from '@/app/api/chat/users/route'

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

function groupConvo(title: string | null = 'Ops') {
  return {
    id: GROUP_ID,
    isGroup: true,
    title,
    user1Id: null,
    user2Id: null,
    participants: [{ lastReadAt: null, userId: ME.dbId }, { userId: OTHER.id }, { userId: MEMBER.id }, { userId: NORI.id }],
  }
}

function createdMessage(over: Record<string, unknown> = {}) {
  return {
    id: 'msg-1',
    body: 'hello there',
    senderId: ME.dbId,
    createdAt: new Date('2026-12-28T12:00:00.000Z'),
    fileName: null,
    fileUrl: null,
    fileSize: null,
    fileMimeType: null,
    ...over,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.NEXT_PUBLIC_APP_URL
  delete process.env.NORI_CHAT_USER_EMAIL
  getAuthUser.mockResolvedValue(ME)
  sendPushToUser.mockResolvedValue({ sent: 1, failed: 0 })
  mockPrisma.user.findUnique.mockResolvedValue({ id: OTHER.id })
  mockPrisma.user.findFirst.mockResolvedValue({ id: NORI.id })
  mockPrisma.chatConversation.upsert.mockResolvedValue({ id: DM_ID })
  mockPrisma.chatConversation.update.mockResolvedValue({})
  mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
  mockPrisma.chatMessage.create.mockResolvedValue(createdMessage())
  mockPrisma.chatMessage.groupBy.mockResolvedValue([])
  mockPrisma.chatMessage.count.mockResolvedValue(0)
  mockPrisma.chatParticipant.findMany.mockResolvedValue([])
  mockPrisma.user.findMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] } } }) => {
    const ids = args?.where?.id?.in
    if (ids) return ids.map(id => ({ id, chatActiveAt: null }))
    return []
  })
})

describe('formatChatPushPreview', () => {
  it('returns the trimmed body when it fits', () => {
    expect(formatChatPushPreview('  hello  ')).toBe('hello')
  })

  it('truncates a long body cleanly with an ellipsis', () => {
    const body = `${'word '.repeat(40)}end`
    const preview = formatChatPushPreview(body)
    expect(preview.endsWith('…')).toBe(true)
    expect(preview.length).toBeLessThanOrEqual(141)
    expect(preview.includes('  ')).toBe(false)
  })

  it('uses the file name when there is no body', () => {
    expect(formatChatPushPreview('', 'photo.png')).toBe('Sent photo.png')
    expect(formatChatPushPreview(null, null)).toBe('Sent an attachment')
  })
})

describe('chatAppUrl', () => {
  it('falls back to the production Openline URL', () => {
    expect(chatAppUrl()).toBe('https://openlinemobility.vercel.app')
    process.env.NEXT_PUBLIC_APP_URL = 'https://example.test'
    expect(chatAppUrl()).toBe('https://example.test')
  })
})

describe('POST /api/chat/messages Web Push', () => {
  it('sends Web Push to the DM recipient', async () => {
    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: OTHER.id, body: 'hello there' }),
    }))
    expect(res.status).toBe(200)
    expect(sendPushToUser).toHaveBeenCalledTimes(1)
    expect(sendPushToUser).toHaveBeenCalledWith(OTHER.id, {
      title: 'Maurice',
      body: 'hello there',
      url: 'https://openlinemobility.vercel.app',
      tag: `olm-chat-${DM_ID}`,
      kind: 'chat',
      conversationId: DM_ID,
    })
  })

  it('sends Web Push to every non-sender group member and skips Nori', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(groupConvo('Ops'))
    mockPrisma.chatConversation.upsert.mockResolvedValue({ id: GROUP_ID })
    mockPrisma.chatMessage.create.mockResolvedValue(createdMessage({ body: 'standup' }))

    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: GROUP_ID, body: 'standup' }),
    }))
    expect(res.status).toBe(200)
    const pushedIds = sendPushToUser.mock.calls.map(call => call[0]).sort()
    expect(pushedIds).toEqual([MEMBER.id, OTHER.id].sort())
    expect(sendPushToUser).toHaveBeenCalledWith(OTHER.id, expect.objectContaining({
      title: 'Maurice in Ops',
      body: 'standup',
      tag: `olm-chat-${GROUP_ID}`,
    }))
  })

  it('uses the sender name when a group has no title', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(groupConvo(null))
    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: GROUP_ID, body: 'hi' }),
    }))
    expect(res.status).toBe(200)
    expect(sendPushToUser).toHaveBeenCalledWith(OTHER.id, expect.objectContaining({ title: 'Maurice' }))
  })

  it('handles attachment-only messages', async () => {
    mockPrisma.chatMessage.create.mockResolvedValue(createdMessage({
      body: null,
      fileName: 'invoice.pdf',
      fileUrl: 'https://blob.test/chat-file',
      fileSize: 4,
      fileMimeType: 'application/pdf',
    }))

    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toUserId: OTHER.id,
        file: { name: 'invoice.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('file').toString('base64') },
      }),
    }))
    expect(res.status).toBe(200)
    expect(sendPushToUser).toHaveBeenCalledWith(OTHER.id, expect.objectContaining({
      body: 'Sent invoice.pdf',
    }))
  })

  it('still returns 200 if push fails', async () => {
    sendPushToUser.mockRejectedValue(new Error('vapid down'))
    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: OTHER.id, body: 'hello there' }),
    }))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ id: 'msg-1', body: 'hello there' })
  })

  it('does not send Web Push to the Nori bot in a DM', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: NORI.id })
    mockPrisma.chatConversation.findUnique.mockResolvedValue({
      ...dmConvo(),
      user2Id: NORI.id,
    })
    const res = await postChatMessage(new NextRequest('http://localhost/api/chat/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId: NORI.id, body: 'hey nori' }),
    }))
    expect(res.status).toBe(200)
    expect(sendPushToUser).not.toHaveBeenCalled()
  })
})

describe('GET /api/chat/users Nori presence', () => {
  it('marks Nori online even with no lastSeenAt', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: NORI.id, name: NORI.name, email: NORI.email, lastSeenAt: null },
      { id: OTHER.id, name: OTHER.name, email: OTHER.email, lastSeenAt: null },
    ])

    const res = await getChatUsers()
    expect(res.status).toBe(200)
    const body = await res.json()
    const nori = body.users.find((u: { id: string }) => u.id === NORI.id)
    const other = body.users.find((u: { id: string }) => u.id === OTHER.id)
    expect(nori.online).toBe(true)
    expect(other.online).toBe(false)
  })
})
