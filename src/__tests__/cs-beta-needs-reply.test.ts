/**
 * Proposed responses should appear only while a buyer message still needs a reply.
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  csBetaHasAnsweringOutboundAfterLatestInbound,
  csBetaShouldShowProposedResponse,
} from '../lib/cs-beta/needs-reply'

const INBOUND_AT = '2026-12-22T19:10:00.000Z'
const HOLDOVER_AT = '2026-12-22T19:10:05.000Z'
const FOLLOW_UP_AT = '2026-12-22T19:40:00.000Z'
const REPLY_AT = '2026-12-22T19:23:17.853Z'
const NEXT_INBOUND_AT = '2026-12-22T19:33:22.000Z'

const inbound = { direction: 'INBOUND', receivedAt: INBOUND_AT }
const holdover = { direction: 'OUTBOUND', kind: 'HOLDOVER', receivedAt: HOLDOVER_AT }
const followUp = { direction: 'OUTBOUND', kind: 'FOLLOW_UP', receivedAt: FOLLOW_UP_AT }
const sellerReply = { direction: 'OUTBOUND', receivedAt: REPLY_AT }
const nextInbound = { direction: 'INBOUND', receivedAt: NEXT_INBOUND_AT }

describe('cs beta proposed-response visibility', () => {
  it('shows a proposed response while a buyer message still needs review', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'NEEDS_REVIEW',
      messages: [inbound],
    })).toBe(true)
  })

  it('hides a leftover proposed response after the reply was sent', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'SENT',
      messages: [inbound, sellerReply],
      sendAttempts: [{ status: 'SENT', sentAt: REPLY_AT }],
    })).toBe(false)
  })

  it('hides a leftover proposed response after No Response Needed', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'NO_RESPONSE_NEEDED',
      messages: [inbound],
    })).toBe(false)
  })

  it('hides a stale NEEDS_REVIEW thread whose current buyer turn was already sent', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'NEEDS_REVIEW',
      messages: [inbound, sellerReply],
      sendAttempts: [{ status: 'SENT', sentAt: REPLY_AT }],
    })).toBe(false)
  })

  it('keeps the draft visible after a holdover auto-reply', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'NEEDS_REVIEW',
      messages: [inbound, holdover],
    })).toBe(true)
    expect(csBetaHasAnsweringOutboundAfterLatestInbound([inbound, holdover])).toBe(false)
  })

  it('keeps a pending draft visible after an extra follow-up message', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'NEEDS_REVIEW',
      messages: [inbound, followUp],
    })).toBe(true)
  })

  it('shows a new proposed response after the buyer writes again', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'NEEDS_REVIEW',
      messages: [inbound, sellerReply, nextInbound],
      sendAttempts: [{ status: 'SENT', sentAt: REPLY_AT }],
    })).toBe(true)
  })

  it('still shows the proposed response while an approved reply is waiting to send', () => {
    expect(csBetaShouldShowProposedResponse({
      status: 'SEND_FAILED',
      messages: [inbound],
    })).toBe(true)
    expect(csBetaShouldShowProposedResponse({
      status: 'APPROVED',
      messages: [inbound],
    })).toBe(true)
  })
})

const mockPrisma = {
  csBetaThread: { findUnique: jest.fn(), update: jest.fn() },
  csBetaDraft: { create: jest.fn() },
  $transaction: jest.fn(),
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/maximus-auth', () => ({ checkMaximusCsBetaAuth: jest.fn() }))
jest.mock('@/lib/cs-beta/admin', () => ({
  requireCsBetaAdmin: jest.fn(),
  isAuthUser: (value: unknown) => !(value instanceof NextResponse) && !!value && typeof value === 'object' && 'dbId' in (value as object),
}))

import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { POST as postDraft } from '@/app/api/maximus/cs-beta/threads/[id]/draft/route'
import { POST as postFeedback } from '@/app/api/cs-beta/[id]/feedback/route'

const maximusAuthMock = checkMaximusCsBetaAuth as jest.MockedFunction<typeof checkMaximusCsBetaAuth>
const requireAdminMock = requireCsBetaAdmin as jest.MockedFunction<typeof requireCsBetaAdmin>

const THREAD_ID = 'thread-needs-reply-1'

function draftBody() {
  return {
    summary: 'Buyer asked about shipping.',
    proposedResponse: 'Your order has shipped.',
    confidence: 90,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  maximusAuthMock.mockReturnValue(null)
  requireAdminMock.mockResolvedValue({ dbId: 'u1', email: 'admin@openline.us', name: 'Admin' } as never)
  mockPrisma.$transaction.mockImplementation(async (ops: unknown) => ops)
  mockPrisma.csBetaDraft.create.mockResolvedValue({ id: 'draft-1' })
  mockPrisma.csBetaThread.update.mockResolvedValue({})
})

describe('POST /api/maximus/cs-beta/threads/[id]/draft', () => {
  it('rejects a new draft on a thread that was already replied to', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue({
      id: THREAD_ID,
      status: 'SENT',
      messages: [inbound, sellerReply],
      sendAttempts: [{ status: 'SENT', sentAt: REPLY_AT }],
    })
    const res = await postDraft(
      new NextRequest(`http://localhost/api/maximus/cs-beta/threads/${THREAD_ID}/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
        body: JSON.stringify(draftBody()),
      }),
      { params: { id: THREAD_ID } },
    )
    expect(res.status).toBe(409)
    expect(mockPrisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a new draft after No Response Needed', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue({
      id: THREAD_ID,
      status: 'NO_RESPONSE_NEEDED',
      messages: [inbound],
      sendAttempts: [],
    })
    const res = await postDraft(
      new NextRequest(`http://localhost/api/maximus/cs-beta/threads/${THREAD_ID}/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
        body: JSON.stringify(draftBody()),
      }),
      { params: { id: THREAD_ID } },
    )
    expect(res.status).toBe(409)
    expect(mockPrisma.$transaction).not.toHaveBeenCalled()
  })

  it('accepts a draft when a new buyer message needs review', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue({
      id: THREAD_ID,
      status: 'NEEDS_REVIEW',
      messages: [inbound, sellerReply, nextInbound],
      sendAttempts: [{ status: 'SENT', sentAt: REPLY_AT }],
    })
    const res = await postDraft(
      new NextRequest(`http://localhost/api/maximus/cs-beta/threads/${THREAD_ID}/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
        body: JSON.stringify(draftBody()),
      }),
      { params: { id: THREAD_ID } },
    )
    expect(res.status).toBe(200)
    expect(mockPrisma.$transaction).toHaveBeenCalled()
  })
})

describe('POST /api/cs-beta/[id]/feedback', () => {
  it('rejects approving a leftover draft after No Response Needed', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue({
      id: THREAD_ID,
      status: 'NO_RESPONSE_NEEDED',
      proposedResponse: 'Old draft',
      isSample: true,
      outboundAttachments: null,
      drafts: [],
      messages: [inbound],
      sendAttempts: [],
    })
    const res = await postFeedback(
      new NextRequest(`http://localhost/api/cs-beta/${THREAD_ID}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'APPROVE_AS_IS', reason: 'Looks good' }),
      }),
      { params: { id: THREAD_ID } },
    )
    expect(res.status).toBe(409)
  })
})
