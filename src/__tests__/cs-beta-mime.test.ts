import {
  buildCsBetaReplyMime,
  csBetaBodyToHtml,
  escapeCsBetaHtml,
  normalizeCsBetaNewlines,
  toCsBetaCrlfBody,
} from '../lib/cs-beta/mime'

function decodeBase64Parts(mime: string): { plain: string; html: string } {
  const plainMatch = mime.match(/Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/)
  const htmlMatch = mime.match(/Content-Type: text\/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/)
  if (!plainMatch || !htmlMatch) {
    throw new Error('MIME is missing a text/plain or text/html body part')
  }
  return {
    plain: Buffer.from(plainMatch[1].replace(/\s+/g, ''), 'base64').toString('utf8'),
    html: Buffer.from(htmlMatch[1].replace(/\s+/g, ''), 'base64').toString('utf8'),
  }
}

const SAMPLE_REPLY = [
  'Hi Pedro,',
  '',
  'Good morning.',
  '',
  'Directions:',
  '1 - Visit https://www.icloud.com/find',
  '2 - Sign in using the Apple ID associated with the returned iMac.',
  '',
  'Best regards,',
  'Maximus',
  'Prime Mobility Customer Service',
].join('\n')

describe('cs beta outbound body formatting', () => {
  it('normalizes LF, CR, and CRLF to the same newline form', () => {
    expect(normalizeCsBetaNewlines('a\r\nb\rc\nd')).toBe('a\nb\nc\nd')
    expect(toCsBetaCrlfBody('a\nb\r\nc\rd')).toBe('a\r\nb\r\nc\r\nd')
  })

  it('keeps single line breaks and blank-line paragraph breaks in the CRLF body', () => {
    const crlf = toCsBetaCrlfBody(SAMPLE_REPLY)
    expect(crlf).toContain('Hi Pedro,\r\n\r\nGood morning.\r\n\r\nDirections:\r\n1 - Visit https://www.icloud.com/find\r\n2 - Sign in')
    expect(crlf).toContain('Best regards,\r\nMaximus\r\nPrime Mobility Customer Service')
    expect(crlf).not.toMatch(/(^|[^\r])\n/)
    expect(crlf.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
  })

  it('escapes HTML and turns each newline into one <br> without mangling URLs', () => {
    expect(escapeCsBetaHtml('Tom & Jerry <3> "quote"')).toBe('Tom &amp; Jerry &lt;3&gt; &quot;quote&quot;')
    const html = csBetaBodyToHtml('See https://www.icloud.com/find?a=1&b=2\nNext line\n\nA & B <tag>')
    expect(html).toBe('<div>See https://www.icloud.com/find?a=1&amp;b=2<br>\r\nNext line<br>\r\n<br>\r\nA &amp; B &lt;tag&gt;</div>')
    expect(html).not.toContain('<p>')
    expect(html.match(/<br>/g)?.length).toBe(3)
  })
})

describe('cs beta reply MIME', () => {
  it('sends multipart/alternative with CRLF plain text and matching HTML breaks', () => {
    const mime = buildCsBetaReplyMime({
      from: 'Maximus <maximus@openline.us>',
      to: 'buyer@marketplace.amazon.com',
      subject: 'Re: Order inquiry from Amazon customer Pedro',
      body: SAMPLE_REPLY,
      inReplyTo: '<abc@amazon>',
    })

    expect(mime).toContain('Content-Type: multipart/alternative;')
    expect(mime).toContain('In-Reply-To: <abc@amazon>')
    expect(mime).toContain('References: <abc@amazon>')
    expect(mime).toContain('To: buyer@marketplace.amazon.com')

    const decoded = decodeBase64Parts(mime)
    expect(decoded.plain).toBe(toCsBetaCrlfBody(SAMPLE_REPLY))
    expect(decoded.plain).toContain('\r\n\r\n')
    expect(decoded.plain).not.toMatch(/(^|[^\r])\n/)
    expect(decoded.html).toBe(csBetaBodyToHtml(SAMPLE_REPLY))
    expect(decoded.html).toContain('Directions:<br>')
    expect(decoded.html).toContain('Best regards,<br>')
    expect(decoded.html).toContain('https://www.icloud.com/find')
  })

  it('normalizes mixed CRLF input so Amazon does not receive bare LF bodies', () => {
    const mime = buildCsBetaReplyMime({
      from: 'Maximus <maximus@openline.us>',
      to: 'buyer@marketplace.amazon.com',
      subject: 'Re: Order question',
      body: 'Hi Pedro,\r\n\r\nGood morning.\nBest regards,\rMaximus',
    })
    const decoded = decodeBase64Parts(mime)
    expect(decoded.plain).toBe('Hi Pedro,\r\n\r\nGood morning.\r\nBest regards,\r\nMaximus')
    expect(decoded.html).toBe('<div>Hi Pedro,<br>\r\n<br>\r\nGood morning.<br>\r\nBest regards,<br>\r\nMaximus</div>')
  })

  it('nests the alternative body with attachments and keeps threading headers', () => {
    const mime = buildCsBetaReplyMime({
      from: 'Maximus <maximus@openline.us>',
      to: 'buyer@marketplace.amazon.com',
      subject: 'Re: Order question',
      body: 'Here is your return label.\n\nBest regards,\nMaximus',
      inReplyTo: '<abc@amazon>',
      attachments: [{
        filename: 'return-label.pdf',
        contentType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-sample').toString('base64'),
        size: 11,
      }],
    })

    expect(mime).toContain('Content-Type: multipart/mixed;')
    expect(mime).toContain('Content-Type: multipart/alternative;')
    expect(mime).toContain('Content-Disposition: attachment; filename="return-label.pdf"')
    expect(mime).toContain('In-Reply-To: <abc@amazon>')
    expect(mime).toContain('References: <abc@amazon>')
    expect(mime).toContain(Buffer.from('%PDF-sample').toString('base64'))

    const decoded = decodeBase64Parts(mime)
    expect(decoded.plain).toBe('Here is your return label.\r\n\r\nBest regards,\r\nMaximus')
    expect(decoded.html).toContain('Here is your return label.<br>')
  })
})
