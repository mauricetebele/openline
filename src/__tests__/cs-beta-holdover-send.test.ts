const mockPrisma = {
  csBetaHoldoverSettings: { findUnique: jest.fn() },
  csBetaHoldoverCustomWindow: { findMany: jest.fn() },
  csBetaThread: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
  csBetaMessage: { create: jest.fn() },
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/email/google', () => ({ sendRawMessage: jest.fn() }))
jest.mock('@/lib/cs-beta/mailbox', () => ({ getCsBetaMailboxStatus: jest.fn() }))

import { sendRawMessage } from '@/lib/email/google'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'
import { maybeSendCsBetaHoldover } from '@/lib/cs-beta/holdover-send'

const sendRawMessageMock = sendRawMessage as jest.MockedFunction<typeof sendRawMessage>
const mailboxMock = getCsBetaMailboxStatus as jest.MockedFunction<typeof getCsBetaMailboxStatus>

beforeEach(() => {
  jest.clearAllMocks()
  mockPrisma.csBetaHoldoverSettings.findUnique.mockResolvedValue(null)
  mockPrisma.csBetaHoldoverCustomWindow.findMany.mockResolvedValue([])
  mailboxMock.mockResolvedValue({
    mailbox: 'maximus@openline.us',
    connected: true,
    reason: null,
    accountId: 'acct-1',
    displayName: 'Maximus',
    email: 'maximus@openline.us',
  })
  sendRawMessageMock.mockResolvedValue({ id: 'gmail-holdover-1' })
  mockPrisma.csBetaThread.findUnique.mockResolvedValue({ lastHoldoverWindowKey: null, status: 'NEEDS_REVIEW' })
  mockPrisma.csBetaThread.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.csBetaThread.update.mockResolvedValue({})
  mockPrisma.csBetaMessage.create.mockResolvedValue({ id: 'msg-holdover-1' })
})

const saturday = new Date('2026-12-26T18:00:00.000Z')

describe('cs beta holdover send', () => {
  it('sends once during an active weekend window and keeps NEEDS_REVIEW', async () => {
    const result = await maybeSendCsBetaHoldover({
      threadId: 't1',
      isSample: false,
      buyerName: 'Alex Buyer',
      replyToAddress: 'buyer@marketplace.amazon.com',
      subject: 'Order question',
      gmailThreadId: 'g1',
      rfcMessageId: '<buyer@amazon>',
      receivedAt: saturday,
    })
    expect(result).toMatchObject({ attempted: true, sent: true, windowKey: 'weekly:2026-12-25' })
    expect(sendRawMessageMock).toHaveBeenCalledTimes(1)
    expect(mockPrisma.csBetaMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: 'HOLDOVER',
        bodyText: 'Hello Alex Buyer, we have received your inquiry, and will respond to you on the next business day.',
      }),
    })
    expect(mockPrisma.csBetaThread.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: expect.objectContaining({ status: 'NEEDS_REVIEW' }),
    })
  })

  it('does not send a second holdover in the same window', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue({
      lastHoldoverWindowKey: 'weekly:2026-12-25',
      status: 'NEEDS_REVIEW',
    })
    const result = await maybeSendCsBetaHoldover({
      threadId: 't1',
      isSample: false,
      buyerName: 'Alex Buyer',
      replyToAddress: 'buyer@marketplace.amazon.com',
      subject: 'Order question',
      gmailThreadId: 'g1',
      rfcMessageId: '<buyer@amazon>',
      receivedAt: saturday,
    })
    expect(result).toMatchObject({ sent: false, skipped: 'duplicate' })
    expect(sendRawMessageMock).not.toHaveBeenCalled()
  })

  it('does not break ingest when Gmail send fails', async () => {
    sendRawMessageMock.mockRejectedValue(new Error('Gmail unavailable'))
    const result = await maybeSendCsBetaHoldover({
      threadId: 't1',
      isSample: false,
      buyerName: 'Alex Buyer',
      replyToAddress: 'buyer@marketplace.amazon.com',
      subject: 'Order question',
      gmailThreadId: 'g1',
      rfcMessageId: '<buyer@amazon>',
      receivedAt: saturday,
    })
    expect(result.sent).toBe(false)
    expect(result.attempted).toBe(true)
    expect(result.error).toMatch(/Gmail unavailable/)
  })

  it('skips sample threads', async () => {
    const result = await maybeSendCsBetaHoldover({
      threadId: 't1',
      isSample: true,
      buyerName: 'Sample',
      replyToAddress: 'buyer@marketplace.amazon.com',
      subject: 'Sample',
      gmailThreadId: 'g1',
      rfcMessageId: null,
      receivedAt: saturday,
    })
    expect(result.skipped).toBe('sample')
    expect(sendRawMessageMock).not.toHaveBeenCalled()
  })
})
