/**
 * eBay Marketplace Account Deletion/Closure endpoint: challenge hash, GET
 * validation, POST acknowledgement, and public middleware access.
 */
import { NextRequest } from 'next/server'
import {
  DEFAULT_EBAY_DELETION_ENDPOINT_URL,
  ebayChallengeResponse,
} from '@/lib/ebay/account-deletion'
import { GET, POST } from '@/app/api/ebay/account-deletion/route'
import { middleware } from '@/middleware'

const CHALLENGE_CODE = 'abc123'
const VERIFICATION_TOKEN = 'openline-ebay-verify-token-32ch'
const ENDPOINT_URL = DEFAULT_EBAY_DELETION_ENDPOINT_URL
// SHA-256 hex of CHALLENGE_CODE + VERIFICATION_TOKEN + ENDPOINT_URL
const EXPECTED_CHALLENGE_RESPONSE =
  '2a7b0ca74d7851b31058519f299be0d628bd133bcce494795450df077da38aad'

const originalEnv = { ...process.env }

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key]
  }
  Object.assign(process.env, originalEnv)
}

beforeEach(() => {
  restoreEnv()
  process.env.EBAY_VERIFICATION_TOKEN = VERIFICATION_TOKEN
  delete process.env.EBAY_DELETION_ENDPOINT_URL
})

afterEach(() => {
  restoreEnv()
  jest.restoreAllMocks()
})

describe('ebayChallengeResponse', () => {
  it('hashes challengeCode + verificationToken + endpointUrl in that order', () => {
    expect(ebayChallengeResponse(CHALLENGE_CODE, VERIFICATION_TOKEN, ENDPOINT_URL)).toBe(
      EXPECTED_CHALLENGE_RESPONSE,
    )
  })
})

describe('middleware PUBLIC_PATHS', () => {
  it('lets unauthenticated /api/ebay/account-deletion through instead of redirecting to login', () => {
    const res = middleware(new NextRequest('http://localhost/api/ebay/account-deletion?challenge_code=abc123'))
    expect(res.status).toBe(200)
    expect(res.headers.get('location')).toBeNull()
  })
})

describe('GET /api/ebay/account-deletion', () => {
  it('returns the challengeResponse JSON for a known challenge_code', async () => {
    const res = await GET(
      new NextRequest(
        `http://localhost/api/ebay/account-deletion?challenge_code=${CHALLENGE_CODE}`,
      ),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/application\/json/)
    await expect(res.json()).resolves.toEqual({ challengeResponse: EXPECTED_CHALLENGE_RESPONSE })
  })

  it('returns 400 when challenge_code is missing', async () => {
    const res = await GET(new NextRequest('http://localhost/api/ebay/account-deletion'))
    expect(res.status).toBe(400)
  })

  it('returns 500 when EBAY_VERIFICATION_TOKEN is missing and does not log the token', async () => {
    delete process.env.EBAY_VERIFICATION_TOKEN
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = await GET(
      new NextRequest(
        `http://localhost/api/ebay/account-deletion?challenge_code=${CHALLENGE_CODE}`,
      ),
    )
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.error).toMatch(/EBAY_VERIFICATION_TOKEN/)
    const logged = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).not.toContain(VERIFICATION_TOKEN)
  })
})

describe('POST /api/ebay/account-deletion', () => {
  it('acknowledges a MARKETPLACE_ACCOUNT_DELETION notification with 200', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    const res = await POST(
      new NextRequest('http://localhost/api/ebay/account-deletion', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION', schemaVersion: '1.0', deprecated: false },
          notification: {
            notificationId: 'nid-123',
            eventDate: '2026-12-29T00:00:00.000Z',
            publishDate: '2026-12-29T00:00:01.000Z',
            publishAttemptCount: 1,
            data: { username: 'buyer1', userId: 'user-ebay-1', eiasToken: 'secret-eias-token' },
          },
        }),
      }),
    )
    expect(res.status).toBe(200)
    const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).toContain('MARKETPLACE_ACCOUNT_DELETION')
    expect(logged).toContain('nid-123')
    expect(logged).toContain('user-ebay-1')
    expect(logged).not.toContain('secret-eias-token')
  })

  it('returns 200 for malformed JSON without throwing', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await POST(
      new NextRequest('http://localhost/api/ebay/account-deletion', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not-json',
      }),
    )
    expect(res.status).toBe(200)
    expect(warnSpy).toHaveBeenCalled()
  })
})
