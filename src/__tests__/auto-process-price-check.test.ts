/**
 * Unit tests for the Auto Process "possible price mistake" rule
 * (src/lib/auto-process/price-check.ts). No DB — prisma is mocked.
 */
const mockPrisma = {
  productGradeMarketplaceSku: { findMany: jest.fn() },
  product: { findMany: jest.fn() },
  $queryRaw: jest.fn(),
}
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))

import {
  evaluatePriceCheck, loadPriceCheckContext, perUnitSalePrice, priceCheckNote,
  priceCheckOrder, resolveSkuProductGrade, toCents, type PriceCheckContext,
} from '@/lib/auto-process/price-check'
import { SKIP_CATEGORY_LABELS } from '@/lib/auto-process/run-types'

const ctx = (over: Partial<PriceCheckContext> = {}): PriceCheckContext => ({
  amazonMappings: new Map(), directProducts: new Map(), fgAvgUnitCost: new Map(), ...over,
})
const order = (itemPrice: number | string | null, sellerSku: string | null = 'SKU-1', quantityOrdered = 1, gradeId: string | null = null) =>
  ({ items: [{ sellerSku, itemPrice, quantityOrdered, gradeId }] })

describe('evaluatePriceCheck', () => {
  it('skips when cost > price, reason shows both values', () => {
    const d = evaluatePriceCheck(150, 99.99)
    expect(d.kind).toBe('skip')
    if (d.kind === 'skip') {
      expect(d.reason).toBe('Possible price mistake: finished goods avg unit cost ($150.00) is higher than sale price ($99.99)')
    }
  })
  it('does not skip when cost == price', () => expect(evaluatePriceCheck(100, 100).kind).toBe('pass'))
  it('does not skip when cost < price', () => expect(evaluatePriceCheck(80, 100).kind).toBe('pass'))
  it('does not skip without cost data', () => {
    expect(evaluatePriceCheck(null, 100).kind).toBe('unchecked')
    expect(evaluatePriceCheck(undefined, 100).kind).toBe('unchecked')
    expect(evaluatePriceCheck(NaN, 100).kind).toBe('unchecked')
  })
  it('does not skip with a missing sale price', () => expect(evaluatePriceCheck(100, null).kind).toBe('unchecked'))
  it('skips a $0 sale price when cost is positive', () => {
    const d = evaluatePriceCheck(25, 0)
    expect(d.kind).toBe('skip')
    if (d.kind === 'skip') expect(d.reason).toContain('sale price ($0.00)')
  })
  it('does not skip $0 cost vs $0 price', () => expect(evaluatePriceCheck(0, 0).kind).toBe('pass'))
  it('compares in cents (float noise is not a mistake)', () => {
    expect(evaluatePriceCheck(0.1 + 0.2, 0.3).kind).toBe('pass')
    expect(evaluatePriceCheck(100.004, 100).kind).toBe('pass')
    expect(evaluatePriceCheck(100.006, 100).kind).toBe('skip')
    expect(toCents(1.005)).toBe(101)
    expect(toCents(19.999999999)).toBe(2000)
  })
})

describe('perUnitSalePrice', () => {
  it('divides the line total by quantity', () => expect(perUnitSalePrice('200.00', 2)).toBe(100))
  it('handles null / bad quantity', () => {
    expect(perUnitSalePrice(null, 1)).toBeNull()
    expect(perUnitSalePrice(10, 0)).toBeNull()
  })
})

describe('resolveSkuProductGrade', () => {
  const c = ctx({
    amazonMappings: new Map([
      ['A', [{ productId: 'p1', gradeId: 'g1' }, { productId: 'p1', gradeId: 'g1' }]],
      ['AMBIG', [{ productId: 'p1', gradeId: 'g1' }, { productId: 'p2', gradeId: 'g1' }]],
    ]),
    directProducts: new Map([['A', 'pX'], ['DIRECT', 'p3']]),
  })
  it('uses the Amazon mapping first (duplicates of the same combo are fine)', () =>
    expect(resolveSkuProductGrade({ sellerSku: 'A' }, c)).toEqual({ ok: true, productId: 'p1', gradeId: 'g1', source: 'marketplace_sku' }))
  it('is conservative on ambiguous mappings', () =>
    expect(resolveSkuProductGrade({ sellerSku: 'AMBIG' }, c).ok).toBe(false))
  it('falls back to a direct Product.sku match only with a known grade', () => {
    expect(resolveSkuProductGrade({ sellerSku: 'DIRECT' }, c).ok).toBe(false)
    expect(resolveSkuProductGrade({ sellerSku: 'DIRECT', gradeId: 'g9' }, c))
      .toEqual({ ok: true, productId: 'p3', gradeId: 'g9', source: 'product_sku' })
  })
  it('unmapped / missing SKU → not resolved', () => {
    expect(resolveSkuProductGrade({ sellerSku: 'NOPE' }, c).ok).toBe(false)
    expect(resolveSkuProductGrade({ sellerSku: null }, c).ok).toBe(false)
  })
})

describe('priceCheckOrder', () => {
  const c = ctx({
    amazonMappings: new Map([['SKU-1', [{ productId: 'p1', gradeId: 'g1' }]], ['SKU-NG', [{ productId: 'p2', gradeId: null }]]]),
    fgAvgUnitCost: new Map([['p1:g1', 120], ['p2:', 50]]),
  })
  it('skips when FG avg cost beats the sale price', () => {
    const r = priceCheckOrder(order('100.00'), c)
    expect(r.kind).toBe('skip')
    expect(priceCheckNote('Step 4', r)).toContain('Possible price mistake')
  })
  it('passes when sale price is higher, with a trail note', () => {
    const r = priceCheckOrder(order('130.00'), c)
    expect(r.kind).toBe('pass')
    expect(priceCheckNote('Step 4', r)).toBe('Step 4: price check OK — finished goods avg unit cost $120.00 ≤ sale price $130.00')
  })
  it('matches a null grade mapping to null-grade inventory', () =>
    expect(priceCheckOrder(order(40, 'SKU-NG'), c).kind).toBe('skip'))
  it('no FG cost data for the product+grade → not checked', () => {
    const r = priceCheckOrder(order(1), ctx({ amazonMappings: c.amazonMappings }))
    expect(r.kind).toBe('unchecked')
  })
  it('missing sale price / unmapped SKU / no SKU → not checked', () => {
    expect(priceCheckOrder(order(null), c).kind).toBe('unchecked')
    expect(priceCheckOrder(order(1, 'OTHER'), c).kind).toBe('unchecked')
    expect(priceCheckOrder(order(1, null), c).kind).toBe('unchecked')
  })
  it('ignores zero-qty lines when finding the sold item', () => {
    const o = { items: [{ sellerSku: 'X', itemPrice: 0, quantityOrdered: 0 }, { sellerSku: 'SKU-1', itemPrice: 100, quantityOrdered: 1 }] }
    expect(priceCheckOrder(o, c).kind).toBe('skip')
  })
})

describe('loadPriceCheckContext (mocked prisma)', () => {
  beforeEach(() => jest.clearAllMocks())

  it('maps SKU → product+grade via Amazon mappings and loads FG avg cost', async () => {
    mockPrisma.productGradeMarketplaceSku.findMany.mockResolvedValue([{ sellerSku: 'SKU-1', productId: 'p1', gradeId: 'g1' }])
    mockPrisma.product.findMany.mockResolvedValue([])
    mockPrisma.$queryRaw.mockResolvedValue([{ productId: 'p1', gradeId: 'g1', avgUnitCost: 120 }, { productId: 'p1', gradeId: 'g2', avgUnitCost: 999 }])
    const c = await loadPriceCheckContext([order(100)])
    expect(mockPrisma.productGradeMarketplaceSku.findMany.mock.calls[0][0].where).toEqual({ sellerSku: { in: ['SKU-1'] }, marketplace: 'amazon' })
    expect(c.fgAvgUnitCost.get('p1:g1')).toBe(120)
    const r = priceCheckOrder(order(100), c)
    expect(r.kind).toBe('skip')
    if (r.kind === 'skip') expect(r.reason).toBe('Possible price mistake: finished goods avg unit cost ($120.00) is higher than sale price ($100.00)')
  })

  it('skips the cost query when nothing resolves', async () => {
    mockPrisma.productGradeMarketplaceSku.findMany.mockResolvedValue([])
    mockPrisma.product.findMany.mockResolvedValue([])
    const c = await loadPriceCheckContext([order(100, 'UNMAPPED')])
    expect(mockPrisma.$queryRaw).not.toHaveBeenCalled()
    expect(priceCheckOrder(order(100, 'UNMAPPED'), c).kind).toBe('unchecked')
  })

  it('propagates DB errors (the cycle catches them and does not skip)', async () => {
    mockPrisma.productGradeMarketplaceSku.findMany.mockRejectedValue(new Error('db down'))
    mockPrisma.product.findMany.mockResolvedValue([])
    await expect(loadPriceCheckContext([order(100)])).rejects.toThrow('db down')
  })
})

describe('skip category', () => {
  it('has a label', () => expect(SKIP_CATEGORY_LABELS.price_mistake).toBe('Possible price mistake'))
})
