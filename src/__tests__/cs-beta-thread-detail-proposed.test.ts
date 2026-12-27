/**
 * Thread detail tells desktop and mobile whether to render a proposed response.
 */
const mockPrisma = {
  csBetaThread: { findUnique: jest.fn(), update: jest.fn() },
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/cs-beta/order-context', () => ({
  loadCsBetaOrderContext: jest.fn().mockResolvedValue({ found: false, reason: null, message: null, order: null }),
}))
jest.mock('@/lib/cs-beta/mailbox', () => ({
  getCsBetaMailboxStatus: jest.fn().mockResolvedValue({
    mailbox: 'maximus@openline.us',
    connected: true,
    reason: null,
  }),
}))

import { loadCsBetaThreadDetail } from '@/lib/cs-beta/thread-detail'

function thread(over: Record<string, unknown> = {}) {
  return {
    id: 'thread-1',
    amazonOrderId: '111-1234567-1234567',
    status: 'SENT',
    proposedResponse: 'Leftover draft that should stay stored.',
    rewriteStatus: null,
    rewriteRequestedAt: null,
    outboundAttachments: null,
    messages: [
      { id: 'm1', direction: 'INBOUND', bodyText: 'Where is my order?', receivedAt: new Date('2026-12-22T19:10:00.000Z'), attachments: null },
      { id: 'm2', direction: 'OUTBOUND', bodyText: 'It shipped.', receivedAt: new Date('2026-12-22T19:23:00.000Z'), attachments: null },
    ],
    drafts: [],
    feedback: [],
    sendAttempts: [{ status: 'SENT', sentAt: new Date('2026-12-22T19:23:00.000Z') }],
    escalations: [],
    ...over,
  }
}

describe('loadCsBetaThreadDetail proposed-response flag', () => {
  it('keeps the stored draft but hides it after the reply was sent', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(thread())
    const detail = await loadCsBetaThreadDetail('thread-1')
    expect(detail?.thread.proposedResponse).toBe('Leftover draft that should stay stored.')
    expect(detail?.thread.showProposedResponse).toBe(false)
  })

  it('shows the proposed response again after a new buyer message', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(thread({
      status: 'NEEDS_REVIEW',
      messages: [
        { id: 'm1', direction: 'INBOUND', bodyText: 'Where is my order?', receivedAt: new Date('2026-12-22T19:10:00.000Z'), attachments: null },
        { id: 'm2', direction: 'OUTBOUND', bodyText: 'It shipped.', receivedAt: new Date('2026-12-22T19:23:00.000Z'), attachments: null },
        { id: 'm3', direction: 'INBOUND', bodyText: 'Thanks, one more question.', receivedAt: new Date('2026-12-22T19:33:00.000Z'), attachments: null },
      ],
    }))
    const detail = await loadCsBetaThreadDetail('thread-1')
    expect(detail?.thread.showProposedResponse).toBe(true)
  })
})
