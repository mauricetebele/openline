/**
 * Clearly labeled SAMPLE threads for local/preview review of CS Beta.
 * These are invented examples. They are not imported from historical buyer mail.
 */
import { prisma } from '@/lib/prisma'
import { csBetaThreadKey } from './parse'

const SAMPLE_ACCOUNT_SELLER = 'SAMPLE-CS-BETA'
const ORDER_A = '111-0000001-0000001'
const ORDER_B = '111-0000002-0000002'
const ORDER_MISSING = '111-0000003-0000003'

async function ensureSampleAccount() {
  const existing = await prisma.amazonAccount.findFirst({ where: { sellerId: SAMPLE_ACCOUNT_SELLER } })
  if (existing) return existing
  return prisma.amazonAccount.create({
    data: {
      sellerId: SAMPLE_ACCOUNT_SELLER,
      marketplaceId: 'ATVPDKIKX0DER',
      marketplaceName: 'Amazon.com (SAMPLE)',
      accessTokenEnc: 'sample',
      refreshTokenEnc: 'sample',
      tokenExpiresAt: new Date(Date.now() + 86400000),
      isActive: false,
    },
  })
}

async function ensureSampleOrder(accountId: string, amazonOrderId: string, data: {
  orderStatus: string
  purchaseDate: Date
  shipToName: string
  items: { sku: string; title: string; qty: number; price: number }[]
  tracking?: { carrier: string; tracking: string }
  cancel?: { reason: string }
  notes?: string
}) {
  const existing = await prisma.order.findFirst({ where: { amazonOrderId, accountId } })
  if (existing) return existing
  return prisma.order.create({
    data: {
      accountId,
      amazonOrderId,
      orderStatus: data.orderStatus,
      purchaseDate: data.purchaseDate,
      lastUpdateDate: data.purchaseDate,
      orderTotal: data.items.reduce((s, i) => s + i.price * i.qty, 0),
      shipToName: data.shipToName,
      shipToCity: 'Austin',
      shipToState: 'TX',
      shipCarrier: data.tracking?.carrier,
      shipTracking: data.tracking?.tracking,
      shippedAt: data.tracking ? data.purchaseDate : null,
      isBuyerRequestedCancel: !!data.cancel,
      buyerCancelReason: data.cancel?.reason,
      internalNotes: data.notes,
      items: {
        create: data.items.map((it, i) => ({
          orderItemId: `${amazonOrderId}-${i + 1}`,
          sellerSku: it.sku,
          title: it.title,
          quantityOrdered: it.qty,
          quantityShipped: data.tracking ? it.qty : 0,
          itemPrice: it.price,
        })),
      },
    },
  })
}

export async function loadCsBetaSampleData() {
  const account = await ensureSampleAccount()

  await ensureSampleOrder(account.id, ORDER_A, {
    orderStatus: 'Shipped',
    purchaseDate: new Date('2026-12-10T15:00:00Z'),
    shipToName: 'Sample Buyer A',
    items: [{ sku: 'SAMPLE-IP14-128', title: 'SAMPLE iPhone 14 128GB Unlocked', qty: 1, price: 429 }],
    tracking: { carrier: 'UPS', tracking: '1ZSAMPLE0000000001' },
    notes: 'SAMPLE internal note: buyer asked about a hairline scratch on arrival.',
  })
  await ensureSampleOrder(account.id, ORDER_B, {
    orderStatus: 'Pending',
    purchaseDate: new Date('2026-12-20T12:00:00Z'),
    shipToName: 'Sample Buyer B',
    items: [{ sku: 'SAMPLE-PIXEL-8', title: 'SAMPLE Pixel 8 128GB', qty: 1, price: 389 }],
    cancel: { reason: 'SAMPLE: buyer requested cancellation before shipment' },
    notes: 'SAMPLE: cancel request still open.',
  })

  const existingReturn = await prisma.mFNReturn.findFirst({ where: { accountId: account.id, orderId: ORDER_A } })
  if (!existingReturn) {
    await prisma.mFNReturn.create({
      data: {
        accountId: account.id,
        orderId: ORDER_A,
        returnStatus: 'Authorized',
        returnReason: 'Defective',
        buyerComment: 'SAMPLE: screen has a scratch that was not in the listing photos.',
        resolution: 'Refund',
        trackingNumber: '1ZSAMPLERETURN001',
        returnCarrier: 'UPS',
        quantity: 1,
        sku: 'SAMPLE-IP14-128',
        title: 'SAMPLE iPhone 14 128GB Unlocked',
        returnDate: new Date('2026-12-18T10:00:00Z'),
      },
    })
  }

  await prisma.freeReplacement.upsert({
    where: { replacementOrderId: '111-0000009-0000009' },
    update: {},
    create: {
      accountId: account.id,
      replacementOrderId: '111-0000009-0000009',
      originalOrderId: ORDER_A,
      asin: 'B00SAMPLE1',
      title: 'SAMPLE replacement iPhone 14',
      shippedAt: new Date('2026-12-19T16:00:00Z'),
    },
  })

  const threads = [
    {
      amazonOrderId: ORDER_A as string | null,
      buyerAlias: 'sample-buyer-a@marketplace.amazon.com',
      buyerName: 'Sample Buyer A',
      subject: 'SAMPLE: Question about order 111-0000001-0000001',
      summary: 'SAMPLE inquiry: buyer reports a scratch and asks whether a return is already open.',
      proposedResponse: 'SAMPLE DRAFT: Hi, we see your order shipped UPS 1ZSAMPLE0000000001 and a return is authorized. Please use the prepaid label in Your Orders. We will inspect the device when it arrives.',
      confidence: 72,
      confidenceReason: 'SAMPLE: order, tracking, and return records are present, but the scratch claim is unverified.',
      messages: [
        {
          gmailMessageId: 'sample-cs-beta-msg-a1',
          body: [
            'SAMPLE MESSAGE — not a real buyer email.',
            '',
            'You have received a message from an Amazon customer.',
            '',
            'Order ID: 111-0000001-0000001',
            '',
            '#  ASIN        Product Name',
            '1  B00SAMPLE1  SAMPLE iPhone 14 128GB Unlocked',
            '',
            '------------- Begin message -------------',
            'Hi, the phone arrived with a scratch on the screen. I started a return. Can you confirm you received the request?',
            '------------- End message -------------',
            '',
            'Was this email helpful?',
            'Report suspicious activity',
          ].join('\n'),
          receivedAt: new Date('2026-12-18T14:02:00Z'),
        },
        {
          gmailMessageId: 'sample-cs-beta-msg-a2',
          body: 'SAMPLE MESSAGE — follow-up.\n\nAlso, will I get a replacement or a refund?',
          receivedAt: new Date('2026-12-19T09:11:00Z'),
        },
      ],
      attachments: [{ url: null, filename: 'sample-scratch-photo.jpg', contentType: 'image/jpeg', size: 0 }],
    },
    {
      amazonOrderId: ORDER_B as string | null,
      buyerAlias: 'sample-buyer-b@marketplace.amazon.com',
      buyerName: 'Sample Buyer B',
      subject: 'SAMPLE: Please cancel order 111-0000002-0000002',
      summary: 'SAMPLE inquiry: buyer wants to cancel an unshipped order.',
      proposedResponse: 'SAMPLE DRAFT: Hi, your order has not shipped yet. We can cancel it and you will not be charged. Please confirm you still want the cancellation.',
      confidence: 88,
      confidenceReason: 'SAMPLE: order is unshipped and a cancel request is already flagged.',
      messages: [
        {
          gmailMessageId: 'sample-cs-beta-msg-b1',
          body: 'SAMPLE MESSAGE — not a real buyer email.\n\nPlease cancel this order. I ordered the wrong model.',
          receivedAt: new Date('2026-12-20T18:40:00Z'),
        },
      ],
    },
    {
      amazonOrderId: ORDER_MISSING as string | null,
      buyerAlias: 'sample-buyer-c@marketplace.amazon.com',
      buyerName: 'Sample Buyer C',
      subject: 'SAMPLE: Where is order 111-0000003-0000003?',
      summary: 'SAMPLE inquiry: buyer asks for tracking, but this order id is not in the database.',
      proposedResponse: 'SAMPLE DRAFT: Hi, we are looking up this order now and will follow up with tracking as soon as we locate it.',
      confidence: 41,
      confidenceReason: 'SAMPLE: order number parsed, but no matching Openline order row.',
      messages: [
        {
          gmailMessageId: 'sample-cs-beta-msg-c1',
          body: 'SAMPLE MESSAGE — not a real buyer email.\n\nI have not received tracking for order 111-0000003-0000003.',
          receivedAt: new Date('2026-12-21T11:05:00Z'),
        },
      ],
    },
    {
      amazonOrderId: null as string | null,
      buyerAlias: 'sample-buyer-d@marketplace.amazon.com',
      buyerName: 'Sample Buyer D',
      subject: 'SAMPLE: Does this phone work on T-Mobile?',
      summary: 'SAMPLE pre-sale question with no order number.',
      proposedResponse: 'SAMPLE DRAFT: Hi, this unlocked model works on T-Mobile as long as the listing says Unlocked. I can confirm the exact SKU if you share the listing link.',
      confidence: 64,
      confidenceReason: 'SAMPLE: pre-sale compatibility question; no order record to check.',
      messages: [
        {
          gmailMessageId: 'sample-cs-beta-msg-d1',
          body: 'SAMPLE MESSAGE — not a real buyer email.\n\nDoes the unlocked iPhone 14 in your store work on T-Mobile?',
          receivedAt: new Date('2026-12-21T16:22:00Z'),
        },
      ],
    },
    {
      amazonOrderId: ORDER_A as string | null,
      buyerAlias: 'sample-buyer-e@marketplace.amazon.com',
      buyerName: 'Sample Buyer E',
      subject: 'SAMPLE: Pregunta sobre el pedido 111-0000001-0000001',
      summary: 'SAMPLE inquiry: Spanish-speaking buyer asks about a scratch and return status.',
      proposedResponse: 'SAMPLE DRAFT: Hola, vemos que su pedido se envió por UPS 1ZSAMPLE0000000001 y la devolución ya está autorizada. Use la etiqueta prepagada en Sus pedidos. Revisaremos el dispositivo cuando llegue.',
      proposedResponseLanguage: 'Spanish',
      proposedResponseEnglish: 'SAMPLE DRAFT: Hi, we see your order shipped UPS 1ZSAMPLE0000000001 and a return is already authorized. Please use the prepaid label in Your Orders. We will inspect the device when it arrives.',
      confidence: 70,
      confidenceReason: 'SAMPLE: Spanish proposed response for English-preview review.',
      messages: [
        {
          gmailMessageId: 'sample-cs-beta-msg-e1',
          body: 'SAMPLE MESSAGE — not a real buyer email.\n\nHola, el teléfono llegó con un rasguño en la pantalla. Ya inicié una devolución. ¿Pueden confirmar que recibieron la solicitud?',
          receivedAt: new Date('2026-12-22T10:15:00Z'),
        },
      ],
    },
  ]

  const created: string[] = []
  for (const t of threads) {
    const threadKey = csBetaThreadKey({
      amazonOrderId: t.amazonOrderId,
      buyerAlias: t.buyerAlias,
      gmailThreadId: `sample-thread-${t.buyerAlias}`,
    })
    const last = t.messages[t.messages.length - 1]
    const thread = await prisma.csBetaThread.upsert({
      where: { threadKey },
      update: {
        summary: t.summary,
        proposedResponse: t.proposedResponse,
        proposedResponseLanguage: 'proposedResponseLanguage' in t ? t.proposedResponseLanguage : 'English',
        proposedResponseEnglish: 'proposedResponseEnglish' in t ? t.proposedResponseEnglish : null,
        confidence: t.confidence,
        confidenceReason: t.confidenceReason,
        isSample: true,
        status: 'NEEDS_REVIEW',
        rewriteStatus: null,
        rewriteError: null,
      },
      create: {
        threadKey,
        amazonOrderId: t.amazonOrderId,
        buyerAlias: t.buyerAlias,
        buyerName: t.buyerName,
        replyToAddress: t.buyerAlias,
        gmailThreadId: `sample-thread-${t.buyerAlias}`,
        subject: t.subject,
        status: 'NEEDS_REVIEW',
        summary: t.summary,
        proposedResponse: t.proposedResponse,
        proposedResponseLanguage: 'proposedResponseLanguage' in t ? t.proposedResponseLanguage : 'English',
        proposedResponseEnglish: 'proposedResponseEnglish' in t ? t.proposedResponseEnglish : null,
        confidence: t.confidence,
        confidenceReason: t.confidenceReason,
        isSample: true,
        lastMessageAt: last.receivedAt,
      },
    })
    created.push(thread.id)

    for (const [i, m] of t.messages.entries()) {
      await prisma.csBetaMessage.upsert({
        where: { gmailMessageId: m.gmailMessageId },
        update: {},
        create: {
          threadId: thread.id,
          gmailMessageId: m.gmailMessageId,
          gmailThreadId: thread.gmailThreadId,
          direction: 'INBOUND',
          sender: `${t.buyerName} <${t.buyerAlias}>`,
          replyTo: t.buyerAlias,
          subject: t.subject,
          bodyText: m.body,
          receivedAt: m.receivedAt,
          attachments: i === 0 && 'attachments' in t ? t.attachments : undefined,
        },
      })
    }

    const existingDraft = await prisma.csBetaDraft.findFirst({ where: { threadId: thread.id } })
    if (!existingDraft) {
      await prisma.csBetaDraft.create({
        data: {
          threadId: thread.id,
          summary: t.summary,
          proposedResponse: t.proposedResponse,
          confidence: t.confidence,
          confidenceReason: t.confidenceReason,
        },
      })
    }
  }

  const existingGuideline = await prisma.csBetaGuideline.findFirst({ where: { proposedBy: 'sample' } })
  if (!existingGuideline) {
    await prisma.csBetaGuideline.create({
      data: {
        body: 'SAMPLE guideline: never promise a refund until the return is authorized in Amazon and the order record is confirmed.',
        status: 'PROPOSED',
        proposedBy: 'sample',
      },
    })
  }

  return { threadIds: created, sample: true }
}

export async function clearCsBetaSampleData() {
  const threads = await prisma.csBetaThread.findMany({ where: { isSample: true }, select: { id: true } })
  const ids = threads.map((t: { id: string }) => t.id)
  if (ids.length) {
    await prisma.csBetaThread.deleteMany({ where: { id: { in: ids } } })
  }
  await prisma.csBetaGuideline.deleteMany({ where: { proposedBy: 'sample' } })
  const account = await prisma.amazonAccount.findFirst({ where: { sellerId: SAMPLE_ACCOUNT_SELLER } })
  if (account) {
    await prisma.freeReplacement.deleteMany({ where: { accountId: account.id } })
    await prisma.mFNReturn.deleteMany({ where: { accountId: account.id } })
    await prisma.order.deleteMany({ where: { accountId: account.id } })
    await prisma.amazonAccount.delete({ where: { id: account.id } })
  }
  return { deletedThreads: ids.length }
}
