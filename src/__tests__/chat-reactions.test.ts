/**
 * Chat message reactions: toggle on/off, switch emoji, reject invalid input,
 * and refuse unauthorized or inaccessible conversations.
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
const OTHER = { id: 'user-other', name: 'Alex' }
const MSG_ID = 'msg-1'
const DM_ID = 'convo-dm'

const mockPrisma = {
  chatMessage: { findUnique: jest.fn() },
  chatConversation: { findUnique: jest.fn() },
  chatMessageReaction: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
}

const getAuthUser = jest.fn()

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/get-auth-user', () => ({ getAuthUser: (...args: unknown[]) => getAuthUser(...args) }))

import { POST as postReaction } from '@/app/api/chat/messages/[id]/reaction/route'
import { summarizeChatReactions, applyOptimisticReaction } from '@/lib/chat-reactions'

function reactionReq(emoji: unknown) {
  return new NextRequest(`http://localhost/api/chat/messages/${MSG_ID}/reaction`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ emoji }),
  })
}

function dmConvo(userId = ME.dbId) {
  return {
    id: DM_ID,
    isGroup: false,
    title: null,
    user1Id: userId,
    user2Id: OTHER.id,
    participants: [],
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  getAuthUser.mockResolvedValue(ME)
  mockPrisma.chatMessage.findUnique.mockResolvedValue({ id: MSG_ID, conversationId: DM_ID })
  mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo())
  mockPrisma.chatMessageReaction.findUnique.mockResolvedValue(null)
  mockPrisma.chatMessageReaction.findMany.mockResolvedValue([
    { emoji: '👍', userId: ME.dbId, user: { name: ME.name } },
  ])
  mockPrisma.chatMessageReaction.create.mockResolvedValue({ id: 'rxn-1' })
  mockPrisma.chatMessageReaction.update.mockResolvedValue({ id: 'rxn-1' })
  mockPrisma.chatMessageReaction.delete.mockResolvedValue({ id: 'rxn-1' })
})

describe('summarizeChatReactions', () => {
  it('groups counts, names, and mine', () => {
    expect(summarizeChatReactions([
      { emoji: '👍', userId: ME.dbId, user: { name: 'Maurice' } },
      { emoji: '👍', userId: OTHER.id, user: { name: 'Alex' } },
      { emoji: '👎', userId: OTHER.id, user: { name: 'Alex' } },
    ], ME.dbId)).toEqual([
      { emoji: '👍', count: 2, mine: true, names: ['Maurice', 'Alex'] },
      { emoji: '👎', count: 1, mine: false, names: ['Alex'] },
    ])
  })
})

describe('applyOptimisticReaction', () => {
  it('toggles on, off, and switches emoji', () => {
    const on = applyOptimisticReaction([], '👍', 'Maurice')
    expect(on).toEqual([{ emoji: '👍', count: 1, mine: true, names: ['Maurice'] }])
    const off = applyOptimisticReaction(on, '👍', 'Maurice')
    expect(off).toEqual([])
    const switched = applyOptimisticReaction(on, '👎', 'Maurice')
    expect(switched).toEqual([{ emoji: '👎', count: 1, mine: true, names: ['Maurice'] }])
  })
})

describe('POST /api/chat/messages/[id]/reaction', () => {
  it('creates a reaction when the user has none (toggle on)', async () => {
    const res = await postReaction(reactionReq('👍'), { params: { id: MSG_ID } })
    expect(res.status).toBe(200)
    expect(mockPrisma.chatMessageReaction.create).toHaveBeenCalledWith({
      data: { messageId: MSG_ID, userId: ME.dbId, emoji: '👍' },
    })
    await expect(res.json()).resolves.toEqual({
      reactions: [{ emoji: '👍', count: 1, mine: true, names: ['Maurice'] }],
    })
  })

  it('deletes the reaction when the same emoji is sent again (toggle off)', async () => {
    mockPrisma.chatMessageReaction.findUnique.mockResolvedValue({ id: 'rxn-1', emoji: '👍' })
    mockPrisma.chatMessageReaction.findMany.mockResolvedValue([])
    const res = await postReaction(reactionReq('👍'), { params: { id: MSG_ID } })
    expect(res.status).toBe(200)
    expect(mockPrisma.chatMessageReaction.delete).toHaveBeenCalledWith({ where: { id: 'rxn-1' } })
    expect(mockPrisma.chatMessageReaction.create).not.toHaveBeenCalled()
    await expect(res.json()).resolves.toEqual({ reactions: [] })
  })

  it('updates the row when switching 👍 to 👎', async () => {
    mockPrisma.chatMessageReaction.findUnique.mockResolvedValue({ id: 'rxn-1', emoji: '👍' })
    mockPrisma.chatMessageReaction.findMany.mockResolvedValue([
      { emoji: '👎', userId: ME.dbId, user: { name: ME.name } },
    ])
    const res = await postReaction(reactionReq('👎'), { params: { id: MSG_ID } })
    expect(res.status).toBe(200)
    expect(mockPrisma.chatMessageReaction.update).toHaveBeenCalledWith({
      where: { id: 'rxn-1' },
      data: { emoji: '👎' },
    })
    await expect(res.json()).resolves.toEqual({
      reactions: [{ emoji: '👎', count: 1, mine: true, names: ['Maurice'] }],
    })
  })

  it('rejects an invalid emoji', async () => {
    const res = await postReaction(reactionReq('🔥'), { params: { id: MSG_ID } })
    expect(res.status).toBe(400)
    expect(mockPrisma.chatMessage.findUnique).not.toHaveBeenCalled()
  })

  it('rejects an unauthenticated caller', async () => {
    getAuthUser.mockResolvedValue(null)
    const res = await postReaction(reactionReq('👍'), { params: { id: MSG_ID } })
    expect(res.status).toBe(401)
  })

  it('rejects a user who cannot chat', async () => {
    getAuthUser.mockResolvedValue({ ...ME, role: 'CLIENT', secondaryRoles: [] })
    const res = await postReaction(reactionReq('👍'), { params: { id: MSG_ID } })
    expect(res.status).toBe(403)
  })

  it('rejects a missing message', async () => {
    mockPrisma.chatMessage.findUnique.mockResolvedValue(null)
    const res = await postReaction(reactionReq('👍'), { params: { id: MSG_ID } })
    expect(res.status).toBe(404)
  })

  it('rejects a conversation the user cannot access', async () => {
    mockPrisma.chatConversation.findUnique.mockResolvedValue(dmConvo('someone-else'))
    const res = await postReaction(reactionReq('👍'), { params: { id: MSG_ID } })
    expect(res.status).toBe(404)
    expect(mockPrisma.chatMessageReaction.create).not.toHaveBeenCalled()
  })
})
