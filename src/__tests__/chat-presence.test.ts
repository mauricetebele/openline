/**
 * Chat presence: lastSeenAt window for real users, always-online rule for
 * Maximus, and the chat roster/nudge routes applying that rule.
 */
const NOW = Date.parse('2026-12-28T12:00:00.000Z')
const RECENT = new Date(NOW - 60_000)

const mockPrisma = {
  user: { findMany: jest.fn(), findUnique: jest.fn() },
  chatMessage: { groupBy: jest.fn(), create: jest.fn() },
  chatParticipant: { findMany: jest.fn() },
  chatConversation: { upsert: jest.fn(), update: jest.fn() },
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/get-auth-user', () => ({ getAuthUser: jest.fn() }))
jest.mock('@/lib/push', () => ({ sendPushToUser: jest.fn() }))
jest.mock('@/lib/resend', () => ({ resend: { emails: { send: jest.fn() } } }))

import { NextRequest } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { sendPushToUser } from '@/lib/push'
import { resend } from '@/lib/resend'
import { GET as getChatUsers } from '@/app/api/chat/users/route'
import { POST as postNudge } from '@/app/api/chat/nudge/route'
import {
  ALWAYS_ONLINE_BOT_EMAILS,
  PRESENCE_WINDOW_MS,
  isAlwaysOnlineBot,
  isChatUserOnline,
} from '@/lib/chat'

const STALE = new Date(NOW - PRESENCE_WINDOW_MS - 1)
const getAuthUserMock = getAuthUser as jest.MockedFunction<typeof getAuthUser>
const sendPushMock = sendPushToUser as jest.MockedFunction<typeof sendPushToUser>
const sendEmailMock = resend.emails.send as jest.MockedFunction<typeof resend.emails.send>

const ME = {
  uid: 'fb-maurice',
  email: 'maurice@openline.us',
  dbId: 'user-maurice',
  role: 'ADMIN' as const,
  secondaryRoles: [] as string[],
  name: 'Maurice',
  canAccessOli: false,
  canAccessMail: false,
  canViewPurchaseOrders: false,
  vendorId: null,
}

describe('isAlwaysOnlineBot', () => {
  it('lists Maximus and not Nori', () => {
    expect(ALWAYS_ONLINE_BOT_EMAILS).toEqual(['maximus@openline.us'])
    expect(isAlwaysOnlineBot('maximus@openline.us')).toBe(true)
    expect(isAlwaysOnlineBot('Maximus@Openline.us')).toBe(true)
    expect(isAlwaysOnlineBot('  maximus@openline.us  ')).toBe(true)
    expect(isAlwaysOnlineBot('nori@openline.us')).toBe(false)
    expect(isAlwaysOnlineBot('maurice@openline.us')).toBe(false)
    expect(isAlwaysOnlineBot(null)).toBe(false)
    expect(isAlwaysOnlineBot('')).toBe(false)
  })
})

describe('isChatUserOnline', () => {
  it('marks Maximus online even with no lastSeenAt or a stale lastSeenAt', () => {
    expect(isChatUserOnline({ email: 'maximus@openline.us', lastSeenAt: null }, NOW)).toBe(true)
    expect(isChatUserOnline({ email: 'Maximus@Openline.us', lastSeenAt: STALE }, NOW)).toBe(true)
  })

  it('keeps Nori and other users on the lastSeenAt window', () => {
    expect(isChatUserOnline({ email: 'nori@openline.us', lastSeenAt: null }, NOW)).toBe(false)
    expect(isChatUserOnline({ email: 'nori@openline.us', lastSeenAt: STALE }, NOW)).toBe(false)
    expect(isChatUserOnline({ email: 'nori@openline.us', lastSeenAt: RECENT }, NOW)).toBe(true)
    expect(isChatUserOnline({ email: 'maurice@openline.us', lastSeenAt: RECENT }, NOW)).toBe(true)
    expect(isChatUserOnline({ email: 'maurice@openline.us', lastSeenAt: STALE }, NOW)).toBe(false)
    expect(isChatUserOnline({ email: 'maurice@openline.us', lastSeenAt: null }, NOW)).toBe(false)
  })

  it('treats a lastSeenAt exactly at the window edge as offline', () => {
    const edge = new Date(NOW - PRESENCE_WINDOW_MS)
    expect(isChatUserOnline({ email: 'alex@openline.us', lastSeenAt: edge }, NOW)).toBe(false)
  })
})

describe('GET /api/chat/users presence', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(Date, 'now').mockReturnValue(NOW)
    getAuthUserMock.mockResolvedValue(ME)
    mockPrisma.chatMessage.groupBy.mockResolvedValue([])
    mockPrisma.chatParticipant.findMany.mockResolvedValue([])
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('reports Maximus online with no lastSeenAt, and leaves Nori offline', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: 'user-maximus', name: 'Maximus', email: 'maximus@openline.us', lastSeenAt: null },
      { id: 'user-nori', name: 'Nori', email: 'nori@openline.us', lastSeenAt: null },
      { id: 'user-alex', name: 'Alex', email: 'alex@openline.us', lastSeenAt: RECENT },
      { id: 'user-sam', name: 'Sam', email: 'sam@openline.us', lastSeenAt: STALE },
    ])

    const res = await getChatUsers()
    expect(res.status).toBe(200)
    const body = await res.json() as { users: { email: string; online: boolean }[] }
    const byEmail = Object.fromEntries(body.users.map(u => [u.email, u.online]))

    expect(byEmail['maximus@openline.us']).toBe(true)
    expect(byEmail['nori@openline.us']).toBe(false)
    expect(byEmail['alex@openline.us']).toBe(true)
    expect(byEmail['sam@openline.us']).toBe(false)
  })
})

describe('POST /api/chat/nudge presence', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(Date, 'now').mockReturnValue(NOW)
    getAuthUserMock.mockResolvedValue(ME)
    mockPrisma.chatConversation.upsert.mockResolvedValue({ id: 'dm-1' })
    mockPrisma.chatConversation.update.mockResolvedValue({})
    mockPrisma.chatMessage.create.mockResolvedValue({ id: 'msg-1' })
    sendPushMock.mockResolvedValue({ sent: 0, failed: 0 })
    sendEmailMock.mockResolvedValue({} as Awaited<ReturnType<typeof resend.emails.send>>)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  function nudgeReq(toUserId: string) {
    return new NextRequest('http://localhost/api/chat/nudge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toUserId }),
    })
  }

  it('does not away-alert Maximus when lastSeenAt is missing', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'user-maximus',
      name: 'Maximus',
      email: 'maximus@openline.us',
      lastSeenAt: null,
    })

    const res = await postNudge(nudgeReq('user-maximus'))
    expect(res.status).toBe(200)
    const body = await res.json() as { awayAlerted: boolean }
    expect(body.awayAlerted).toBe(false)
    expect(sendPushMock).not.toHaveBeenCalled()
    expect(sendEmailMock).not.toHaveBeenCalled()
  })

  it('still away-alerts Nori when lastSeenAt is missing', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'user-nori',
      name: 'Nori',
      email: 'nori@openline.us',
      lastSeenAt: null,
    })

    const res = await postNudge(nudgeReq('user-nori'))
    expect(res.status).toBe(200)
    const body = await res.json() as { awayAlerted: boolean }
    expect(body.awayAlerted).toBe(true)
    expect(sendPushMock).toHaveBeenCalled()
  })
})
