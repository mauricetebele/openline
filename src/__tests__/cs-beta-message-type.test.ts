import { classifyCsBetaMessageType, csBetaMessageTypeLabel } from '../lib/cs-beta/message-type'
import { isCsBetaAngryCustomer } from '../lib/cs-beta/angry-customer'

const AMAZON_WRAP = (body: string) => [
  'You have received a message from an Amazon customer.',
  '',
  'Order ID: 111-0000001-0000001',
  '',
  '------------- Begin message -------------',
  body,
  '------------- End message -------------',
  '',
  'Was this email helpful?',
  'Report suspicious activity',
].join('\n')

describe('cs beta message type classifier', () => {
  it('labels a pre-purchase question with no order number', () => {
    expect(classifyCsBetaMessageType({
      amazonOrderId: null,
      subject: 'SAMPLE: Does this phone work on T-Mobile?',
      summary: 'SAMPLE pre-sale question with no order number.',
      latestBuyerMessage: 'Does the unlocked iPhone 14 in your store work on T-Mobile?',
    })).toBe('PRE_ORDER_INQUIRY')
  })

  it('labels delivery, return, refund, cancel, and product issues from buyer text', () => {
    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000003-0000003',
      latestBuyerMessage: 'I have not received tracking for my order. Where is my package?',
    })).toBe('DELIVERY_ISSUE')

    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000001-0000001',
      latestBuyerMessage: 'I started a return. Can you send the return label?',
    })).toBe('RETURN_INQUIRY')

    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000001-0000001',
      latestBuyerMessage: 'I still have not received my refund.',
    })).toBe('REFUND_INQUIRY')

    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000002-0000002',
      latestBuyerMessage: 'Please cancel this order. I ordered the wrong model.',
    })).toBe('CANCELLATION')

    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000001-0000001',
      latestBuyerMessage: 'The phone arrived with a cracked screen and will not charge.',
    })).toBe('PRODUCT_ISSUE')
  })

  it('prefers the latest buyer message over an older summary', () => {
    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000001-0000001',
      subject: 'Question about order 111-0000001-0000001',
      summary: 'Buyer asked about a scratch and a possible return.',
      latestBuyerMessage: 'Thank you, that resolved it.',
    })).toBe('THANK_YOU_CLOSED')
  })

  it('falls back to subject and summary when buyer text is missing', () => {
    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000002-0000002',
      subject: 'SAMPLE: Please cancel order 111-0000002-0000002',
      summary: 'SAMPLE inquiry: buyer wants to cancel an unshipped order.',
    })).toBe('CANCELLATION')
  })

  it('uses General Inquiry when an order exists and no category matches', () => {
    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000001-0000001',
      subject: 'Question about order 111-0000001-0000001',
      latestBuyerMessage: 'Can you confirm the IMEI on this device?',
    })).toBe('GENERAL_INQUIRY')
  })

  it('reads buyer text out of Amazon wrapper emails', () => {
    expect(classifyCsBetaMessageType({
      amazonOrderId: '111-0000001-0000001',
      latestBuyerMessage: AMAZON_WRAP('Please cancel this order. I ordered the wrong model.'),
    })).toBe('CANCELLATION')
  })

  it('maps type ids to the list-card labels', () => {
    expect(csBetaMessageTypeLabel('RETURN_INQUIRY')).toBe('Return Inquiry')
    expect(csBetaMessageTypeLabel('PRE_ORDER_INQUIRY')).toBe('Pre-Order Inquiry')
    expect(csBetaMessageTypeLabel('unknown')).toBe('General Inquiry')
  })
})

describe('cs beta angry customer detector', () => {
  it('flags irate buyer language', () => {
    expect(isCsBetaAngryCustomer('This is outrageous.')).toBe(true)
    expect(isCsBetaAngryCustomer('You sold me a scam.')).toBe(true)
    expect(isCsBetaAngryCustomer('This is unacceptable. I want a refund now.')).toBe(true)
    expect(isCsBetaAngryCustomer('I will file a chargeback and contact my attorney.')).toBe(true)
    expect(isCsBetaAngryCustomer('I am going to the BBB and filing an A-to-z claim.')).toBe(true)
    expect(isCsBetaAngryCustomer('Somebody gotta take responsibility for this stolen package.')).toBe(true)
    expect(isCsBetaAngryCustomer('THIS IS THE WORST SERVICE I HAVE EVER HAD!!!')).toBe(true)
  })

  it('does not flag polite delivery or return questions', () => {
    expect(isCsBetaAngryCustomer('Can you tell me the delivery status of my order?')).toBe(false)
    expect(isCsBetaAngryCustomer('I would like to start a return and get a return label.')).toBe(false)
    expect(isCsBetaAngryCustomer('Please cancel this order. I ordered the wrong model.')).toBe(false)
    expect(isCsBetaAngryCustomer('Thank you for the quick help.')).toBe(false)
    expect(isCsBetaAngryCustomer('Does this unlocked phone work on T-Mobile?')).toBe(false)
  })

  it('ignores Amazon boilerplate around a polite buyer note', () => {
    expect(isCsBetaAngryCustomer(AMAZON_WRAP('Hi, can you confirm the tracking number?'))).toBe(false)
  })

  it('can flag an angry return without treating a calm return as angry', () => {
    expect(isCsBetaAngryCustomer('This return process is ridiculous and unacceptable.')).toBe(true)
    expect(isCsBetaAngryCustomer('Can I return this if it does not fit?')).toBe(false)
  })
})
