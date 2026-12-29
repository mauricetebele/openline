/**
 * eBay Marketplace Account Deletion/Closure helpers.
 * Challenge hash: SHA-256 hex of challengeCode + verificationToken + endpointUrl
 * concatenated in that exact order (eBay Developer Program requirement).
 */
import { createHash } from 'crypto'

export const DEFAULT_EBAY_DELETION_ENDPOINT_URL =
  'https://openlinemobility.vercel.app/api/ebay/account-deletion'

export function ebayDeletionEndpointUrl(): string {
  const fromEnv = process.env.EBAY_DELETION_ENDPOINT_URL?.trim()
  return fromEnv || DEFAULT_EBAY_DELETION_ENDPOINT_URL
}

export function ebayVerificationToken(): string | undefined {
  const token = process.env.EBAY_VERIFICATION_TOKEN?.trim()
  return token || undefined
}

/** Hex SHA-256 of challengeCode + verificationToken + endpointUrl. */
export function ebayChallengeResponse(
  challengeCode: string,
  verificationToken: string,
  endpointUrl: string,
): string {
  return createHash('sha256')
    .update(challengeCode + verificationToken + endpointUrl, 'utf8')
    .digest('hex')
}
