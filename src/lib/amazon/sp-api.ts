/**
 * SP-API base client.
 *
 * Handles:
 *  - Automatic access-token refresh (LWA)
 *  - Exponential-backoff retry on 429 / 503
 *  - NextToken pagination (call fetchAllPages)
 *  - Per-account token refresh synced through DB
 */
import axios, { AxiosInstance, AxiosRequestConfig } from 'axios'
import { prisma } from '@/lib/prisma'
import { decrypt, encrypt } from '@/lib/crypto'
import { refreshAccessToken } from './lwa'

const ENDPOINT = process.env.AMAZON_API_ENDPOINT ?? 'https://sellingpartnerapi-na.amazon.com'

/** Maximum retry attempts on throttle / transient error */
const MAX_RETRIES = 6
/** Base delay ms for exponential backoff (fallback when no rate headers present) */
const BASE_DELAY_MS = 1_000
/** Cap on a single backoff wait. GetOrders restores ~1 token/60s, so we must be
 *  willing to wait a full refill interval — the old 16s ceiling gave up before a
 *  token was ever available, which is what stalled the FBA sync (429 QuotaExceeded). */
const MAX_DELAY_MS = 60_000

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * How long to wait before the next retry of a throttled SP-API call.
 * Prefer Amazon's own signals so we wait exactly as long as the endpoint's quota
 * requires (each endpoint has a different rate), and only fall back to exponential
 * backoff when no headers are present:
 *   1. `Retry-After` (seconds) — explicit server instruction.
 *   2. `x-amzn-RateLimit-Limit` (requests/sec) — wait ~one token's refill.
 *   3. exponential backoff, capped.
 */
function throttleDelayMs(headers: Record<string, unknown> | undefined, attempt: number): number {
  const retryAfter = Number(headers?.['retry-after'])
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(MAX_DELAY_MS, retryAfter * 1_000)

  const rateLimit = Number(headers?.['x-amzn-ratelimit-limit']) // requests per second
  if (Number.isFinite(rateLimit) && rateLimit > 0) return Math.min(MAX_DELAY_MS, (1_000 / rateLimit) * 1.1)

  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt)
}

async function withRetry<T>(fn: () => Promise<T>, attempt = 0, deadlineMs?: number): Promise<T> {
  try {
    return await fn()
  } catch (err: unknown) {
    const res = (err as { response?: { status?: number; data?: unknown; headers?: Record<string, unknown> } })?.response
    const status = res?.status
    if ((status === 429 || status === 503) && attempt < MAX_RETRIES) {
      const delay = throttleDelayMs(res?.headers, attempt) + Math.random() * 400
      // Deadline guard: a single throttle backoff can be up to MAX_DELAY_MS (60s),
      // and MAX_RETRIES of them (6×60s=360s) outlives the serverless function limit
      // (300s). If we'd sleep past the caller's deadline, give up NOW and throw —
      // otherwise the function is killed mid-sleep before it can record the error
      // or advance its watermark, silently stalling the sync (the FBA-sync freeze).
      if (deadlineMs !== undefined && Date.now() + delay >= deadlineMs) {
        console.error(`[SP-API] Giving up after ${attempt} retr${attempt === 1 ? 'y' : 'ies'} (${status}): next backoff ${Math.round(delay)}ms would exceed the function deadline`)
        throw new Error(`SP-API throttled (${status}) and retry budget exhausted before deadline: ${JSON.stringify(res?.data)}`)
      }
      console.warn(`SP-API throttled (${status}). Retry ${attempt + 1}/${MAX_RETRIES} in ${Math.round(delay)}ms`)
      await sleep(delay)
      return withRetry(fn, attempt + 1, deadlineMs)
    }
    console.error('[SP-API] Error:', status, JSON.stringify(res?.data))
    throw new Error(`SP-API error (${status}): ${JSON.stringify(res?.data)}`)
  }
}

export class SpApiClient {
  private accountId: string
  private http: AxiosInstance
  private accessToken = ''
  private tokenExpiresAt = new Date(0)
  // Absolute epoch-ms after which throttle retries should give up instead of
  // sleeping into the serverless kill. Set by long-running callers (e.g. the
  // order-sync cron) so a throttled call fails cleanly in time to be recorded.
  private deadlineMs?: number

  constructor(accountId: string, opts?: { deadlineMs?: number }) {
    this.accountId = accountId
    this.deadlineMs = opts?.deadlineMs
    this.http = axios.create({ baseURL: ENDPOINT, timeout: 30_000 })
  }

  private async ensureFreshToken(): Promise<void> {
    // Refresh 60 s before actual expiry
    if (new Date() < new Date(this.tokenExpiresAt.getTime() - 60_000)) return

    const account = await prisma.amazonAccount.findUniqueOrThrow({
      where: { id: this.accountId },
    })

    // Reuse a still-fresh access token persisted by a previous instance —
    // avoids one LWA refresh round-trip per SpApiClient instantiation.
    if (account.accessTokenEnc && new Date() < new Date(account.tokenExpiresAt.getTime() - 60_000)) {
      try {
        this.accessToken = decrypt(account.accessTokenEnc)
        this.tokenExpiresAt = account.tokenExpiresAt
        return
      } catch {
        // Corrupt/undecryptable stored token — fall through to a fresh LWA refresh
      }
    }

    const refreshToken = decrypt(account.refreshTokenEnc)
    const tokens = await refreshAccessToken(refreshToken)

    // Persist refreshed tokens
    const expiresAt = new Date(Date.now() + tokens.expires_in * 1_000)
    await prisma.amazonAccount.update({
      where: { id: this.accountId },
      data: {
        accessTokenEnc: encrypt(tokens.access_token),
        tokenExpiresAt: expiresAt,
      },
    })

    this.accessToken = tokens.access_token
    this.tokenExpiresAt = expiresAt
  }

  async get<T>(path: string, params?: Record<string, string>): Promise<T> {
    await this.ensureFreshToken()
    const config: AxiosRequestConfig = {
      params,
      headers: {
        'x-amz-access-token': this.accessToken,
        'Content-Type': 'application/json',
      },
    }
    return withRetry(async () => {
      const { data } = await this.http.get<T>(path, config)
      return data
    }, 0, this.deadlineMs)
  }

  async post<T>(path: string, body: unknown, params?: Record<string, string>): Promise<T> {
    await this.ensureFreshToken()
    const config: AxiosRequestConfig = {
      params,
      headers: {
        'x-amz-access-token': this.accessToken,
        'Content-Type': 'application/json',
      },
    }
    return withRetry(async () => {
      const { data } = await this.http.post<T>(path, body, config)
      return data
    }, 0, this.deadlineMs)
  }

  async put<T>(path: string, body: unknown, params?: Record<string, string>): Promise<T> {
    await this.ensureFreshToken()
    const config: AxiosRequestConfig = {
      params,
      headers: {
        'x-amz-access-token': this.accessToken,
        'Content-Type': 'application/json',
      },
    }
    return withRetry(async () => {
      const { data } = await this.http.put<T>(path, body, config)
      return data
    }, 0, this.deadlineMs)
  }

  async delete<T = void>(path: string, params?: Record<string, string>): Promise<T> {
    await this.ensureFreshToken()
    const config: AxiosRequestConfig = {
      params,
      headers: {
        'x-amz-access-token': this.accessToken,
        'Content-Type': 'application/json',
      },
    }
    return withRetry(async () => {
      const { data } = await this.http.delete<T>(path, config)
      return data
    }, 0, this.deadlineMs)
  }

  async patch<T>(path: string, body: unknown, params?: Record<string, string>): Promise<T> {
    await this.ensureFreshToken()
    const config: AxiosRequestConfig = {
      params,
      headers: {
        'x-amz-access-token': this.accessToken,
        'Content-Type': 'application/json',
      },
    }
    return withRetry(async () => {
      const { data } = await this.http.patch<T>(path, body, config)
      return data
    }, 0, this.deadlineMs)
  }

  /**
   * Obtain a Restricted Data Token for accessing PII / restricted fields
   * (e.g. buyerInfo, shippingAddress).  The returned token replaces the
   * regular access token in subsequent requests.
   */
  async getRestrictedDataToken(
    restrictedResources: { method: string; path: string; dataElements?: string[] }[],
  ): Promise<string> {
    await this.ensureFreshToken()
    const { data } = await this.http.post<{ restrictedDataToken: string }>(
      '/tokens/2021-03-01/restrictedDataToken',
      { restrictedResources },
      {
        headers: {
          'x-amz-access-token': this.accessToken,
          'Content-Type': 'application/json',
        },
      },
    )
    return data.restrictedDataToken
  }

  /**
   * GET with a pre-fetched Restricted Data Token instead of the regular LWA token.
   */
  async getWithRDT<T>(path: string, rdt: string, params?: Record<string, string>): Promise<T> {
    const config: AxiosRequestConfig = {
      params,
      headers: {
        'x-amz-access-token': rdt,
        'Content-Type': 'application/json',
      },
    }
    return withRetry(async () => {
      const { data } = await this.http.get<T>(path, config)
      return data
    }, 0, this.deadlineMs)
  }

  /**
   * Fetch all paginated pages using SP-API NextToken pattern.
   * The SDK returns { payload: { [listKey]: T[], NextToken?: string } }
   */
  async fetchAllPages<T>(
    path: string,
    listKey: string,
    params: Record<string, string> = {},
  ): Promise<T[]> {
    const results: T[] = []
    let nextToken: string | undefined

    do {
      const queryParams: Record<string, string> = { ...params }
      if (nextToken) queryParams['NextToken'] = nextToken

      const response = await this.get<{ payload: Record<string, unknown> }>(path, queryParams)
      const page = response.payload?.[listKey] as T[] | undefined
      if (page?.length) results.push(...page)
      nextToken = response.payload?.['NextToken'] as string | undefined

      // Respect approximate rate limits — Finances API: 0.5 req/s
      if (nextToken) await sleep(2_100)
    } while (nextToken)

    return results
  }
}
