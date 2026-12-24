import { extractBuyerWrittenMessage } from '../lib/cs-beta/buyer-message'

const CLASSIC = [
  'You have received a message from an Amazon customer.',
  '',
  'Order ID: 112-1234567-1234567',
  '',
  '#  ASIN        Product Name',
  '1  B0ABC12345  Apple iPhone 14 128GB',
  '',
  '------------- Begin message -------------',
  'Hi, the phone arrived with a cracked screen.',
  'Can you help?',
  '------------- End message -------------',
  '',
  'Was this email helpful?',
  'Yes    No',
  '',
  'Report suspicious activity',
  '',
  'This email was sent from a notification-only address that cannot accept incoming email. Please do not reply to this message.',
  '',
  'Amazon.com',
].join('\n')

const HTMLISH = [
  'You have received a message from an Amazon customer',
  '',
  'Order ID 111-2223334-5556667',
  'ASIN: B00TESTASIN',
  '',
  '------ Begin message',
  '',
  'Please cancel this order. I ordered the wrong model.',
  '',
  '------ End message',
  '',
  'Was this email helpful?',
  'Report suspicious activity',
].join('\n')

const WITH_QUOTE = [
  'You have received a message from an Amazon customer.',
  '------------- Begin message -------------',
  'Thanks, that worked.',
  '',
  'On Tue, Dec 22, 2026 at 3:10 PM Amazon Marketplace wrote:',
  '> Hi, we shipped your order yesterday.',
  '------------- End message -------------',
  'Was this email helpful?',
].join('\n')

const NO_MARKERS = [
  'You have received a message from an Amazon customer.',
  'Order ID: 111-0000001-0000001',
  'ASIN: B00SAMPLE1',
  '',
  'Where is my package? Tracking has not updated.',
  '',
  'Was this email helpful?',
  'Report suspicious activity',
  'This email was sent from a notification-only address that cannot accept incoming email.',
].join('\n')

describe('cs beta buyer message extraction', () => {
  it('extracts the buyer text between Begin message and End message', () => {
    const result = extractBuyerWrittenMessage(CLASSIC)
    expect(result.stripped).toBe(true)
    expect(result.confidence).toBe('high')
    expect(result.buyerText).toBe('Hi, the phone arrived with a cracked screen.\nCan you help?')
    expect(result.originalText).toBe(CLASSIC)
    expect(result.buyerText).not.toMatch(/Was this email helpful/)
    expect(result.buyerText).not.toMatch(/Order ID/)
  })

  it('handles shorter Begin/End markers and CRLF line endings', () => {
    const result = extractBuyerWrittenMessage(HTMLISH.replace(/\n/g, '\r\n'))
    expect(result.stripped).toBe(true)
    expect(result.buyerText).toBe('Please cancel this order. I ordered the wrong model.')
  })

  it('drops quoted prior replies from the highlighted buyer text', () => {
    const result = extractBuyerWrittenMessage(WITH_QUOTE)
    expect(result.buyerText).toBe('Thanks, that worked.')
    expect(result.buyerText).not.toMatch(/Amazon Marketplace wrote/)
  })

  it('strips Amazon header and footer when markers are missing', () => {
    const result = extractBuyerWrittenMessage(NO_MARKERS)
    expect(result.stripped).toBe(true)
    expect(result.confidence).toBe('medium')
    expect(result.buyerText).toBe('Where is my package? Tracking has not updated.')
  })

  it('falls back to the full original text when there is no Amazon wrapper', () => {
    const plain = 'Hi, does this unlocked phone work on T-Mobile?\nThanks!'
    const result = extractBuyerWrittenMessage(plain)
    expect(result.stripped).toBe(false)
    expect(result.confidence).toBe('none')
    expect(result.buyerText).toBe(plain)
  })

  it('falls back safely when extraction would be empty or uncertain', () => {
    const uncertain = 'You have received a message from an Amazon customer.'
    const result = extractBuyerWrittenMessage(uncertain)
    expect(result.buyerText).toBe(uncertain)
    expect(result.stripped).toBe(false)
  })

  it('never drops the original bodyText', () => {
    const result = extractBuyerWrittenMessage(CLASSIC)
    expect(result.originalText).toContain('You have received a message from an Amazon customer.')
    expect(result.originalText).toContain('Report suspicious activity')
  })
})
