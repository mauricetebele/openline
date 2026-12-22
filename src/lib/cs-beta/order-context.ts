import { prisma } from '@/lib/prisma'

function num(v: { toString(): string } | number | null | undefined): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export async function loadCsBetaOrderContext(amazonOrderId: string | null) {
  if (!amazonOrderId) {
    return {
      found: false,
      reason: 'no_order_number' as const,
      message: 'This message has no Amazon order number (for example a pre-sale question).',
      order: null,
    }
  }

  const order = await prisma.order.findFirst({
    where: { amazonOrderId, orderSource: { in: ['amazon', 'backmarket'] } },
    orderBy: { purchaseDate: 'desc' },
    include: {
      items: {
        select: {
          sellerSku: true, asin: true, title: true, quantityOrdered: true,
          quantityShipped: true, itemPrice: true, grade: { select: { grade: true } },
        },
        orderBy: { orderItemId: 'asc' },
      },
      label: { select: { carrier: true, trackingNumber: true } },
      packages: { select: { carrier: true, trackingNumber: true, sequence: true }, orderBy: { sequence: 'asc' } },
    },
  })

  const [mfnReturns, fbaReturns, refunds, fbaRefunds, issuedRefunds, replacements, returnLabels] = await Promise.all([
    prisma.mFNReturn.findMany({
      where: { orderId: amazonOrderId },
      select: {
        rmaId: true, returnStatus: true, returnReason: true, buyerComment: true,
        resolution: true, trackingNumber: true, returnCarrier: true, refundedAmount: true,
        returnDate: true, quantity: true, sku: true, title: true,
      },
      orderBy: { returnDate: 'desc' },
      take: 20,
    }),
    prisma.fbaReturn.findMany({
      where: { orderId: amazonOrderId },
      select: {
        sku: true, title: true, quantity: true, status: true, reason: true,
        customerComments: true, returnDate: true, detailedDisposition: true,
      },
      orderBy: { returnDate: 'desc' },
      take: 20,
    }),
    prisma.refund.findMany({
      where: { orderId: amazonOrderId },
      select: { amount: true, currency: true, postedDate: true, sku: true, reasonCode: true },
      orderBy: { postedDate: 'desc' },
      take: 20,
    }),
    prisma.fbaRefund.findMany({
      where: { orderId: amazonOrderId },
      select: { refundAmount: true, currency: true, refundDate: true, sku: true, title: true },
      orderBy: { refundDate: 'desc' },
      take: 20,
    }),
    prisma.amazonRefundIssued.findMany({
      where: { amazonOrderId },
      select: { amount: true, currency: true, reason: true, feedStatus: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
    prisma.freeReplacement.findMany({
      where: { OR: [{ originalOrderId: amazonOrderId }, { replacementOrderId: amazonOrderId }] },
      select: {
        replacementOrderId: true, originalOrderId: true, asin: true, title: true,
        shippedAt: true, returnTrackingNumber: true, returnCarrierStatus: true,
      },
      take: 10,
    }),
    prisma.returnLabel.findMany({
      where: { amazonOrderId, voided: false },
      select: { trackingNumber: true, serviceLabel: true, createdAt: true },
      take: 10,
    }),
  ])

  if (!order) {
    return {
      found: false,
      reason: 'order_not_found' as const,
      message: `Order ${amazonOrderId} was not found in the Openline database.`,
      order: null,
      returns: { mfn: mfnReturns, fba: fbaReturns },
      refunds: {
        finances: refunds.map(r => ({ ...r, amount: num(r.amount) })),
        fba: fbaRefunds.map(r => ({ ...r, refundAmount: num(r.refundAmount) })),
        issued: issuedRefunds.map(r => ({ ...r, amount: num(r.amount) })),
      },
      replacements,
      returnLabels,
    }
  }

  const packages = order.packages.length
    ? order.packages.map(p => ({ carrier: p.carrier, trackingNumber: p.trackingNumber }))
    : (order.label?.trackingNumber || order.shipTracking)
      ? [{ carrier: order.label?.carrier ?? order.shipCarrier, trackingNumber: order.label?.trackingNumber ?? order.shipTracking }]
      : []

  return {
    found: true,
    reason: null,
    message: null,
    order: {
      id: order.id,
      amazonOrderId: order.amazonOrderId,
      olmNumber: order.olmNumber,
      orderSource: order.orderSource,
      purchaseDate: order.purchaseDate,
      orderStatus: order.orderStatus,
      workflowStatus: order.workflowStatus,
      fulfillmentChannel: order.fulfillmentChannel,
      orderTotal: num(order.orderTotal),
      currency: order.currency,
      shipToName: order.shipToName,
      shipToCity: order.shipToCity,
      shipToState: order.shipToState,
      isBuyerRequestedCancel: order.isBuyerRequestedCancel,
      buyerCancelReason: order.buyerCancelReason,
      isReplacement: order.isReplacement,
      replacedOrderId: order.replacedOrderId,
      internalNotes: order.internalNotes,
      shippedAt: order.shippedAt,
      latestShipDate: order.latestShipDate,
      latestDeliveryDate: order.latestDeliveryDate,
      packages,
      items: order.items.map(i => ({
        sku: i.sellerSku,
        asin: i.asin,
        title: i.title,
        quantity: i.quantityOrdered,
        quantityShipped: i.quantityShipped,
        itemPrice: num(i.itemPrice),
        grade: i.grade?.grade ?? null,
      })),
    },
    returns: {
      mfn: mfnReturns.map(r => ({ ...r, refundedAmount: num(r.refundedAmount) })),
      fba: fbaReturns,
    },
    refunds: {
      finances: refunds.map(r => ({ ...r, amount: num(r.amount) })),
      fba: fbaRefunds.map(r => ({ ...r, refundAmount: num(r.refundAmount) })),
      issued: issuedRefunds.map(r => ({ ...r, amount: num(r.amount) })),
    },
    replacements,
    returnLabels,
  }
}
