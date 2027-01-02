/**
 * Amazon Renewed case-message template for Renewed ASIN requests.
 * Prefill wording is fixed; the seller can edit the draft before approving.
 */
import { parseDifferences, type RenewedAsinDifference } from './types'

export const CASE_MESSAGE_MAX_LENGTH = 20000

export interface RenewedAsinCaseMessageInput {
  referenceAsin: string
  referenceTitle: string
  differences: unknown
  newTitle?: string | null
  assignedUpc?: string | null
  upc?: string | null
  imagesFromAsin?: string | null
  notes?: string | null
}

function differenceLines(differences: RenewedAsinDifference[]): string {
  return differences
    .map(d => `- ${d.attribute}: ${d.referenceValue} → ${d.newValue}`)
    .join('\n')
}

function everythingElseBlock(imagesFromAsin: string | null | undefined): string {
  const imagesAsin = imagesFromAsin?.trim() || ''
  if (imagesAsin) {
    return [
      'Everything else stays the same as the reference.',
      `For the images, please copy over the images from the following ASIN: ${imagesAsin}`,
    ].join('\n')
  }
  return 'Everything else stays the same as the reference, including the images.'
}

/** Build the default Amazon Renewed case message from the request fields. */
export function buildRenewedAsinCaseMessage(input: RenewedAsinCaseMessageInput): string {
  const differences = parseDifferences(input.differences)
  const upc = (input.upc ?? input.assignedUpc ?? '').trim()
  const notes = input.notes?.trim() || ''
  const bullets = differenceLines(differences)

  const parts = [
    'Hello Amazon Renewed team,',
    '',
    "We would like to request for a Renewed ASIN for an Apple product that isn't in the catalog yet. It's a higher configuration of an existing Renewed ASIN.",
    '',
    'Please use the following reference ASIN as a template for the new listing as there are only minor differences in specifications as outline below:',
    '',
    `Reference ASIN: ${input.referenceAsin.trim()}`,
    '',
    `Reference title: ${input.referenceTitle.trim()}`,
    '',
    'Differences from the reference ASIN:',
    '',
  ]
  if (bullets) parts.push(bullets, '')
  parts.push(
    everythingElseBlock(input.imagesFromAsin),
    '',
    'Requested title for the newly created ASIN:',
    (input.newTitle ?? '').trim(),
    '',
    `Blank UPC to associate with the new ASIN: ${upc}`,
    '',
  )
  if (notes) parts.push(notes, '')
  parts.push(
    'Please let us know if you need anything else to create this listing.',
    '',
    'Thank you,',
    'Prime Mobility',
  )
  return parts.join('\n')
}

export function isCaseMessageLocked(request: {
  caseMessageApproved?: string | null
  amazonCaseId?: string | null
  status?: string | null
}): boolean {
  if (request.caseMessageApproved?.trim()) return true
  if (request.amazonCaseId?.trim()) return true
  const status = request.status ?? ''
  return status === 'sending_to_amazon'
    || status === 'submitted_to_amazon'
    || status === 'awaiting_seller_reply'
    || status === 'asin_created'
}
