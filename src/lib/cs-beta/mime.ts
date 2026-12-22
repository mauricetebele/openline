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

  if (attachments.length === 0) {
    return [
      ...headers,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(opts.body, 'utf8').toString('base64')),
    ].join('\r\n')
  }

  const boundary = `csbeta_${Date.now().toString(36)}_${attachments.length}`
  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(opts.body, 'utf8').toString('base64')),
  ]

  for (const att of attachments) {
    const filename = att.filename.replace(/"/g, '')
    parts.push(
      `--${boundary}`,
      `Content-Type: ${att.contentType || 'application/octet-stream'}; name="${filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${filename}"`,
      '',
      wrapBase64(att.contentBase64),
    )
  }
  parts.push(`--${boundary}--`)
  return parts.join('\r\n')
}
