/**
 * Follow-up send path: extra outbound CS Beta messages on an existing thread.
 */
const mockPrisma = {
  csBetaThread: { findUnique: jest.fn(), update: jest.fn() },
  csBetaMessage: { create: jest.fn() },
  $transaction: jest.fn(),
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/email/google', () => ({ sendRawMessage: jest.fn() }))
jest.mock('@/lib/cs-beta/mailbox', () => ({ getCsBetaMailboxStatus: jest.fn() }))
jest.mock('@/lib/cs-beta/attachments', () => {
  const actual = jest.requireActual('@/lib/cs-beta/attachments')
  return { ...actual, loadOutboundAttachmentBytes: jest.fn() }
})

import { NextRequest, NextResponse } from 'next/server'
import { sendRawMessage } from '@/lib/email/google'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'
import { sendCsBetaFollowUp } from '@/lib/cs-beta/follow-up'

jest.mock('@/lib/cs-beta/admin', () => ({
  requireCsBetaAdmin: jest.fn(),
  isAuthUser: (value: unknown) => !(value instanceof NextResponse) && !!value && typeof value === 'object' && 'dbId' in (value as object),
}))
jest.mock('@/lib/cs-beta/thread-detail', () => ({
  loadCsBetaThreadDetail: jest.fn(),
}))

import { requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { loadCsBetaThreadDetail } from '@/lib/cs-beta/thread-detail'
import { POST } from '@/app/api/cs-beta/[id]/send-message/route'

const sendRawMessageMock = sendRawMessage as jest.MockedFunction<typeof sendRawMessage>
const mailboxMock = getCsBetaMailboxStatus as jest.MockedFunction<typeof getCsBetaMailboxStatus>
const requireAdminMock = requireCsBetaAdmin as jest.MockedFunction<typeof requireCsBetaAdmin>
const detailMock = loadCsBetaThreadDetail as jest.MockedFunction<typeof loadCsBetaThreadDetail>

const THREAD_ID = 'thread-follow-up-1'

function sentThread(over: Record<string, unknown> = {}) {
  return {
    id: THREAD_ID,
    status: 'SENT',
    isSample: false,
    replyToAddress: 'buyer@marketplace.amazon.com',
    subject: 'Order question',
    gmailThreadId: 'gmail-thread-1',
    proposedResponse: 'Pending draft stays put.',
    outboundAttachments: [{ url: '/api/cs-beta/files/draft.pdf', filename: 'draft.pdf', contentType: 'application/pdf', size: 12 }],
    messages: [{
      direction: 'INBOUND',
      receivedAt: new Date('2026-12-22T19:10:00.000Z'),
      rfcMessageId: '<buyer@amazon>',
    }],
    ...over,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mailboxMock.mockResolvedValue({
    mailbox: 'maximus@openline.us',
    connected: true,
    reason: null,
    accountId: 'acct-1',
    displayName: 'Maximus',
    email: 'maximus@openline.us',
  })
  sendRawMessageMock.mockResolvedValue({ id: 'gmail-follow-1' })
  mockPrisma.csBetaMessage.create.mockResolvedValue({})
  mockPrisma.csBetaThread.update.mockResolvedValue({})
  mockPrisma.$transaction.mockImplementation(async (ops: unknown) => ops)
  requireAdminMock.mockResolvedValue({ dbId: 'u1', email: 'admin@openline.us', name: 'Admin' } as never)
  detailMock.mockResolvedValue({ thread: { id: THREAD_ID, status: 'SENT' } } as never)
})

describe('cs beta follow-up send', () => {
  it('sends on a SENT thread without requiring an unanswered buyer message', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(sentThread())
    const result = await sendCsBetaFollowUp({
      threadId: THREAD_ID,
      body: 'Just checking in on the replacement.',
      reportedBy: 'admin@openline.us',
    })
    expect(result).toEqual({ ok: true, gmailMessageId: 'gmail-follow-1' })
    expect(sendRawMessageMock).toHaveBeenCalledTimes(1)
    const raw = sendRawMessageMock.mock.calls[0][1]
    const mime = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    expect(mime).toContain('In-Reply-To: <buyer@amazon>')
    expect(mime).toContain('References: <buyer@amazon>')
    expect(sendRawMessageMock.mock.calls[0][2]).toBe('gmail-thread-1')
    expect(mockPrisma.csBetaThread.update).toHaveBeenCalledWith({
      where: { id: THREAD_ID },
      data: { lastMessageAt: expect.any(Date) },
    })
    expect(mockPrisma.csBetaThread.update.mock.calls[0][0].data.status).toBeUndefined()
    expect(mockPrisma.csBetaThread.update.mock.calls[0][0].data.proposedResponse).toBeUndefined()
    expect(mockPrisma.csBetaThread.update.mock.calls[0][0].data.outboundAttachments).toBeUndefined()
  })

  it('sends on REJECTED and NEEDS_REVIEW threads', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(sentThread({ status: 'REJECTED' }))
    await expect(sendCsBetaFollowUp({
      threadId: THREAD_ID,
      body: 'Following up after the rejection.',
      reportedBy: 'admin@openline.us',
    })).resolves.toMatchObject({ ok: true })

    mockPrisma.csBetaThread.findUnique.mockResolvedValue(sentThread({ status: 'NEEDS_REVIEW' }))
    await expect(sendCsBetaFollowUp({
      threadId: THREAD_ID,
      body: 'Quick extra note while the draft is pending.',
      reportedBy: 'admin@openline.us',
    })).resolves.toMatchObject({ ok: true })
  })

  it('never emails sample threads', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(sentThread({ isSample: true }))
    const result = await sendCsBetaFollowUp({
      threadId: THREAD_ID,
      body: 'Hello',
      reportedBy: 'admin@openline.us',
    })
    expect(result.ok).toBe(false)
    expect(sendRawMessageMock).not.toHaveBeenCalled()
  })

  it('rejects an empty body', async () => {
    const result = await sendCsBetaFollowUp({
      threadId: THREAD_ID,
      body: '   ',
      reportedBy: 'admin@openline.us',
    })
    expect(result).toMatchObject({ ok: false, status: 400 })
  })
})

describe('POST /api/cs-beta/[id]/send-message', () => {
  it('returns the updated thread after a follow-up send', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(sentThread({ status: 'APPROVED' }))
    const req = new NextRequest('http://localhost/api/cs-beta/thread-follow-up-1/send-message', {
      method: 'POST',
      body: JSON.stringify({ body: 'Any update on the return?' }),
      headers: { 'content-type': 'application/json' },
    })
    const res = await POST(req, { params: { id: THREAD_ID } })
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json.ok).toBe(true)
    expect(json.thread.id).toBe(THREAD_ID)
  })

  it('requires CS Beta admin access', async () => {
    requireAdminMock.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }) as never)
    const req = new NextRequest('http://localhost/api/cs-beta/thread-follow-up-1/send-message', {
      method: 'POST',
      body: JSON.stringify({ body: 'Hello' }),
      headers: { 'content-type': 'application/json' },
    })
    const res = await POST(req, { params: { id: THREAD_ID } })
    expect(res.status).toBe(403)
    expect(sendRawMessageMock).not.toHaveBeenCalled()
  })
})
