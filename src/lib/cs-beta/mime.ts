import type { CsBetaOutboundFileBytes } from './attachments'

export function encodeHeader(value: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

export function toBase64Url(mime: string): string {
  return Buffer.from(mime, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function wrapBase64(b64: string): string {
  return b64.replace(/[^A-Za-z0-9+/=]/g, '').replace(/.{1,76}/g, '$&\r\n').trim()
}

/** Collapse CR, LF, and CRLF to LF so later conversions stay idempotent. */
export function normalizeCsBetaNewlines(body: string): string {
  return body.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/**
 * RFC 5322 requires CRLF line endings. Amazon Buyer-Seller Messaging decoded
 * CS Beta's LF-only text/plain bodies as a single paragraph, so outbound
 * replies must carry real CRLF breaks after the transfer decoding step.
 */
export function toCsBetaCrlfBody(body: string): string {
  return normalizeCsBetaNewlines(body).replace(/\n/g, '\r\n')
}

export function escapeCsBetaHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * HTML alternative for clients that ignore plain-text newlines. Each original
 * line break becomes a single <br>, so paragraphs and signatures keep their
 * spacing without extra <p> margins or doubled blank lines.
 */
export function csBetaBodyToHtml(body: string): string {
  const escaped = escapeCsBetaHtml(normalizeCsBetaNewlines(body))
  return `<div>${escaped.replace(/\n/g, '<br>\r\n')}</div>`
}

function encodeBodyPart(contentType: 'text/plain' | 'text/html', body: string): string[] {
  return [
    `Content-Type: ${contentType}; charset="UTF-8"`,
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(body, 'utf8').toString('base64')),
  ]
}

function alternativeBodyParts(boundary: string, plainBody: string, htmlBody: string): string[] {
  return [
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    ...encodeBodyPart('text/plain', plainBody),
    `--${boundary}`,
    ...encodeBodyPart('text/html', htmlBody),
    `--${boundary}--`,
  ]
}

export function buildCsBetaReplyMime(opts: {
  from: string
  to: string
  subject: string
  body: string
  inReplyTo?: string | null
  attachments?: CsBetaOutboundFileBytes[]
}): string {
  const attachments = opts.attachments ?? []
  const headers = [
    `From: ${opts.from}`,
    `To: ${opts.to}`,
    `Subject: ${encodeHeader(opts.subject)}`,
    ...(opts.inReplyTo ? [`In-Reply-To: ${opts.inReplyTo}`, `References: ${opts.inReplyTo}`] : []),
    'MIME-Version: 1.0',
  ]
  const plainBody = toCsBetaCrlfBody(opts.body)
  const htmlBody = csBetaBodyToHtml(opts.body)
  const stamp = `${Date.now().toString(36)}_${attachments.length}`
  const altBoundary = `csbeta_alt_${stamp}`

  if (attachments.length === 0) {
    return [
      ...headers,
      ...alternativeBodyParts(altBoundary, plainBody, htmlBody),
    ].join('\r\n')
  }

  const mixedBoundary = `csbeta_mix_${stamp}`
  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    '',
    `--${mixedBoundary}`,
    ...alternativeBodyParts(altBoundary, plainBody, htmlBody),
  ]

  for (const att of attachments) {
    const filename = att.filename.replace(/"/g, '')
    parts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${att.contentType || 'application/octet-stream'}; name="${filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${filename}"`,
      '',
      wrapBase64(att.contentBase64),
    )
  }
  parts.push(`--${mixedBoundary}--`)
  return parts.join('\r\n')
}
