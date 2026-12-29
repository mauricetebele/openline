/**
 * eBay OAuth2 (Authorization Code grant). The seller consents once; we store the
 * long-lived refresh token and mint short-lived access tokens on demand.
 * Docs: https://developer.ebay.com/api-docs/static/oauth-authorization-code-grant.html
 */
import { decrypt } from '@/lib/crypto'

// Scopes needed to read/manage orders via the Sell Fulfillment API.
export const EBAY_SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly',
].join(' ')

export interface EbayCredLike {
  id: string
  environment: string
  appId: string
  certIdEnc: string
  ruName: string
}

export function ebayAuthHost(env: string): string {
  return env === 'sandbox' ? 'https://auth.sandbox.ebay.com' : 'https://auth.ebay.com'
}
export function ebayApiHost(env: string): string {
  return env === 'sandbox' ? 'https://api.sandbox.ebay.com' : 'https://api.ebay.com'
}

/** URL to send the seller to for consent. redirect_uri is the eBay RuName. */
export function ebayAuthorizeUrl(cred: EbayCredLike, state: string): string {
  const p = new URLSearchParams({
    client_id: cred.appId,
    response_type: 'code',
    redirect_uri: cred.ruName,
    scope: EBAY_SCOPES,
    state,
    prompt: 'login',
  })
  return `${ebayAuthHost(cred.environment)}/oauth2/authorize?${p.toString()}`
}

interface TokenResponse {
  access_token: string
  expires_in: number
  refresh_token?: string
  refresh_token_expires_in?: number
}

async function tokenRequest(cred: EbayCredLike, body: Record<string, string>): Promise<TokenResponse> {
  const basic = Buffer.from(`${cred.appId}:${decrypt(cred.certIdEnc)}`).toString('base64')
  const res = await fetch(`${ebayApiHost(cred.environment)}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basic}` },
    body: new URLSearchParams(body).toString(),
  })
  const d = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(d.error_description || d.error || `eBay token request failed (${res.status})`)
  return d as TokenResponse
}

/** Exchange the consent `code` for a refresh token (+ first access token). */
export function ebayExchangeCode(cred: EbayCredLike, code: string): Promise<TokenResponse> {
  return tokenRequest(cred, { grant_type: 'authorization_code', code, redirect_uri: cred.ruName })
}

/** Mint a fresh access token from the stored refresh token. */
export function ebayRefreshAccessToken(cred: EbayCredLike, refreshToken: string): Promise<TokenResponse> {
  return tokenRequest(cred, { grant_type: 'refresh_token', refresh_token: refreshToken, scope: EBAY_SCOPES })
}
