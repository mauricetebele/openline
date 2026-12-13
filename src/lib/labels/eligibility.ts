/**
 * Which orders can receive uploaded / Nori-retrieved Buy Shipping labels.
 *
 * Pure (no server imports) so the client UI and the API routes share one rule:
 *   - orderSource === 'amazon'            (not Back Market / wholesale)
 *   - fulfillmentChannel !== 'AFN'        (merchant-fulfilled; FBA = 'AFN'. NULL is
 *                                          treated as MFN, matching the rest of the repo,
 *                                          e.g. src/lib/pending-grid-orders.ts)
 *   - workflowStatus === 'PROCESSING'     (the app's "Unshipped" tab)
 *   - orderStatus !== 'Canceled'          (Amazon-side cancellation)
 *
 * Amazon orderStatus 'Shipped' is deliberately NOT blocked: buying a label via
 * Seller Central "Buy Shipping" auto-confirms shipment on Amazon, so an order we
 * still have as PROCESSING may already read 'Shipped' there — exactly the case
 * where the label needs to be pulled back into the app.
 */
export interface LabelEligibilityFields {
  orderSource?: string | null
  fulfillmentChannel?: string | null
  workflowStatus: string
  orderStatus?: string | null
}

export function isAmazonMfn(o: Pick<LabelEligibilityFields, 'orderSource' | 'fulfillmentChannel'>): boolean {
  return (o.orderSource ?? 'amazon') === 'amazon' && o.fulfillmentChannel !== 'AFN'
}

/** null when eligible, otherwise a human-readable reason. */
export function labelUploadBlocker(o: LabelEligibilityFields): string | null {
  if ((o.orderSource ?? 'amazon') !== 'amazon') return 'Labels can only be retrieved for Amazon orders.'
  if (o.fulfillmentChannel === 'AFN') return 'FBA (Amazon-fulfilled) orders have no merchant shipping labels.'
  if (o.workflowStatus !== 'PROCESSING') return 'Labels can only be added to Unshipped orders.'
  if (o.orderStatus === 'Canceled') return 'This order is canceled on Amazon.'
  return null
}

export function canHaveUploadedLabels(o: LabelEligibilityFields): boolean {
  return labelUploadBlocker(o) === null
}
