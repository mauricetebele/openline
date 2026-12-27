/**
 * Send-path tests for CS Beta multi-turn threads. Prisma, mailbox, and Gmail
 * are mocked so these stay unit tests with no network or database.
 */
const mockPrisma = {
  csBetaThread: { findUnique: jest.fn(), update: jest.fn() },
  csBetaSendAttempt: { create: jest.fn() },
  csBetaMessage: { create: jest.fn() },
  $transaction: jest.fn(),
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/email/google', () => ({ sendRawMessage: jest.fn() }))
jest.mock('@/lib/cs-beta/mailbox', () => ({ getCsBetaMailboxStatus: jest.fn() }))

import { sendRawMessage } from '@/lib/email/google'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'
import { sendApprovedCsBetaReply } from '@/lib/cs-beta/send'

const sendRawMessageMock = sendRawMessage as jest.MockedFunction<typeof sendRawMessage>
const mailboxMock = getCsBetaMailboxStatus as jest.MockedFunction<typeof getCsBetaMailboxStatus>

const THREAD_ID = 'cmxz1xpgj001ddh6v81qw6a3d'
const FIRST_INBOUND = new Date('2026-12-22T19:10:00.000Z')
const FIRST_SENT = new Date('2026-12-22T19:23:17.853Z')
const FOLLOW_UP_INBOUND = new Date('2026-12-22T19:33:22.000Z')
const SECOND_SENT = new Date('2026-12-22T19:53:10.000Z')
const THIRD_INBOUND = new Date('2026-12-22T20:10:00.000Z')

function approvedThread(over: {
  status?: string
  approvedResponse?: string
  inboundAt?: Date
  lastSentAt?: Date | null
} = {}) {
  return {
    id: THREAD_ID,
    status: over.status ?? 'APPROVED',
    isSample: false,
    approvedResponse: over.approvedResponse ?? 'Thanks for the follow-up.',
    replyToAddress: 'buyer@marketplace.amazon.com',
    subject: 'Order question',
    gmailThreadId: 'gmail-thread-1',
    outboundAttachments: null,
    messages: [{
      direction: 'INBOUND',
      receivedAt: over.inboundAt ?? FOLLOW_UP_INBOUND,
      rfcMessageId: '<follow-up@amazon>',
    }],
    sendAttempts: over.lastSentAt === null
      ? []
      : [{ status: 'SENT', sentAt: over.lastSentAt ?? FIRST_SENT }],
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
  sendRawMessageMock.mockResolvedValue({ id: 'gmail-sent-2' })
  mockPrisma.csBetaSendAttempt.create.mockResolvedValue({})
  mockPrisma.csBetaThread.update.mockResolvedValue({})
  mockPrisma.csBetaMessage.create.mockResolvedValue({})
  mockPrisma.$transaction.mockImplementation(async (ops: unknown) => ops)
})

describe('cs beta sendApprovedCsBetaReply', () => {
  it('blocks a duplicate send of the same approved reply', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(approvedThread({
      status: 'SENT',
      inboundAt: FIRST_INBOUND,
      lastSentAt: FIRST_SENT,
    }))

    const result = await sendApprovedCsBetaReply(THREAD_ID, 'admin@openline.us')

    expect(result).toMatchObject({
      ok: false,
      status: 409,
      error: 'This approved reply was already sent. It will not be sent again.',
    })
    expect(sendRawMessageMock).not.toHaveBeenCalled()
    expect(mockPrisma.csBetaSendAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ threadId: THREAD_ID, status: 'BLOCKED' }),
    })
  })

  it('blocks a retry after the current reply already sent even if status is still APPROVED', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(approvedThread({
      status: 'APPROVED',
      inboundAt: FOLLOW_UP_INBOUND,
      lastSentAt: SECOND_SENT,
    }))

    const result = await sendApprovedCsBetaReply(THREAD_ID, 'admin@openline.us')

    expect(result.ok).toBe(false)
    expect(sendRawMessageMock).not.toHaveBeenCalled()
  })

  it('sends a second reply after a new inbound buyer message on the same thread', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(approvedThread({
      inboundAt: FOLLOW_UP_INBOUND,
      lastSentAt: FIRST_SENT,
      approvedResponse: 'Here is the follow-up answer.',
    }))

    const result = await sendApprovedCsBetaReply(THREAD_ID, 'admin@openline.us')

    expect(result).toEqual({ ok: true, gmailMessageId: 'gmail-sent-2' })
    expect(sendRawMessageMock).toHaveBeenCalledTimes(1)
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mockPrisma.csBetaThread.update).toHaveBeenCalledWith({
      where: { id: THREAD_ID },
      data: {
        status: 'SENT',
        rewriteStatus: null,
        rewriteInstructions: null,
        rewriteRequestedAt: null,
        rewriteRequestedBy: null,
        rewriteError: null,
      },
    })
  })

  it('sends a third-turn reply after another inbound message', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(approvedThread({
      inboundAt: THIRD_INBOUND,
      lastSentAt: SECOND_SENT,
      approvedResponse: 'Third-turn reply.',
    }))

    const result = await sendApprovedCsBetaReply(THREAD_ID, 'admin@openline.us')

    expect(result).toEqual({ ok: true, gmailMessageId: 'gmail-sent-2' })
    expect(sendRawMessageMock).toHaveBeenCalledTimes(1)
  })

  it('sends an already-APPROVED thread whose only SENT attempt was for an earlier inbound', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(approvedThread({
      status: 'APPROVED',
      inboundAt: FOLLOW_UP_INBOUND,
      lastSentAt: FIRST_SENT,
      approvedResponse: 'Edited and approved follow-up.',
    }))

    const result = await sendApprovedCsBetaReply(THREAD_ID, 'admin@openline.us')

    expect(result).toEqual({ ok: true, gmailMessageId: 'gmail-sent-2' })
    expect(sendRawMessageMock).toHaveBeenCalledTimes(1)
    expect(mockPrisma.csBetaSendAttempt.create).not.toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'BLOCKED' }),
    })
  })
})
