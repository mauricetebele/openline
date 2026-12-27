import {
  GWS_CONDITION_PRESETS,
  GWS_RUN_LOG_STATUSES,
  conditionCapSchema,
  deriveGwsIds,
  evaluateGwsProductRule,
  extractGwsBaseId,
  extractGwsSku,
  gwsConfigUpdateSchema,
  gwsProductCreateSchema,
  gwsProductUpdateSchema,
  gwsRunLogSchema,
  matchGwsProduct,
  parseConditionCaps,
  type GwsBotProductRule,
  type GwsBotRuleConfig,
} from '@/lib/gws-bot'

const URL_R = 'https://gowholesale.com/p/apple-iphone-15-pro-128gb/GWS194346195169R'

function product(overrides: Partial<GwsBotProductRule> = {}): GwsBotProductRule {
  return {
    id: 'p1',
    title: 'iPhone 15 Pro 128GB',
    sku: 'GWS194346195169R',
    baseId: '194346195169',
    url: URL_R,
    maxQty: 5,
    enabled: true,
    notes: null,
    conditionCaps: [
      { condition: 'Certified Refurbished', maxPrice: 500 },
      { condition: 'New', maxPrice: 700 },
    ],
    ...overrides,
  }
}

const cfg = (products: GwsBotProductRule[], enabled = true): GwsBotRuleConfig => ({ enabled, products })

describe('constants', () => {
  it('exports condition presets and run log statuses', () => {
    expect(GWS_CONDITION_PRESETS).toEqual(['Certified Refurbished', 'Refurbished', 'New', 'Open Box', 'Used - Like New', 'Used - Good'])
    expect(GWS_RUN_LOG_STATUSES).toEqual([
      'added_to_cart', 'reserved', 'skipped_price_cap', 'skipped_condition', 'skipped_disabled', 'sold_out', 'error',
    ])
  })
})

describe('extractGwsSku', () => {
  it('extracts from a full GoWholesale URL', () => {
    expect(extractGwsSku(URL_R)).toBe('GWS194346195169R')
  })
  it('strips query string, hash and trailing slash', () => {
    expect(extractGwsSku(`${URL_R}?utm_source=email&ref=1`)).toBe('GWS194346195169R')
    expect(extractGwsSku(`${URL_R}#reviews`)).toBe('GWS194346195169R')
    expect(extractGwsSku(`${URL_R}/`)).toBe('GWS194346195169R')
    expect(extractGwsSku(`${URL_R}/?x=1#y`)).toBe('GWS194346195169R')
  })
  it('normalizes a raw SKU (uppercase, trimmed)', () => {
    expect(extractGwsSku('GWS194346195169R')).toBe('GWS194346195169R')
    expect(extractGwsSku('  gws194346195169n ')).toBe('GWS194346195169N')
    expect(extractGwsSku('https://gowholesale.com/p/x/gws194346195169r')).toBe('GWS194346195169R')
    expect(extractGwsSku('GWS194346195169')).toBe('GWS194346195169')
  })
  it('returns null for empty / invalid input', () => {
    expect(extractGwsSku(null)).toBeNull()
    expect(extractGwsSku(undefined)).toBeNull()
    expect(extractGwsSku('')).toBeNull()
    expect(extractGwsSku('   ')).toBeNull()
    expect(extractGwsSku('https://gowholesale.com/p/some-slug')).toBeNull()
    expect(extractGwsSku('ABC123')).toBeNull()
    expect(extractGwsSku('GWS')).toBeNull()
    expect(extractGwsSku('GWSABC')).toBeNull()
  })
})

describe('extractGwsBaseId', () => {
  it('strips the GWS prefix and condition suffix', () => {
    expect(extractGwsBaseId('GWS194346195169R')).toBe('194346195169')
    expect(extractGwsBaseId('GWS194346195169N')).toBe('194346195169')
    expect(extractGwsBaseId('GWS194346195169')).toBe('194346195169')
    expect(extractGwsBaseId('gws194346195169r')).toBe('194346195169')
  })
  it('works on URLs', () => {
    expect(extractGwsBaseId(`${URL_R}?a=b`)).toBe('194346195169')
  })
  it('returns null for non-GWS input', () => {
    expect(extractGwsBaseId('194346195169')).toBeNull()
    expect(extractGwsBaseId('iPhone 15')).toBeNull()
    expect(extractGwsBaseId(null)).toBeNull()
    expect(extractGwsBaseId('')).toBeNull()
  })
})

describe('deriveGwsIds', () => {
  it('prefers a manual SKU over the URL', () => {
    expect(deriveGwsIds({ sku: 'gws111N', url: URL_R })).toEqual({ sku: 'GWS111N', baseId: '111' })
  })
  it('falls back to the URL', () => {
    expect(deriveGwsIds({ sku: '', url: URL_R })).toEqual({ sku: 'GWS194346195169R', baseId: '194346195169' })
  })
  it('keeps a non-GWS manual SKU uppercased with no base id', () => {
    expect(deriveGwsIds({ sku: 'abc-1', url: null })).toEqual({ sku: 'ABC-1', baseId: null })
    expect(deriveGwsIds({})).toEqual({ sku: null, baseId: null })
  })
})

describe('evaluateGwsProductRule — matching tiers', () => {
  it('Tier 1: exact SKU match (case-insensitive, from sku or url)', () => {
    const r = evaluateGwsProductRule(cfg([product()]), { sku: 'gws194346195169r', condition: 'New', unitPrice: 600 })
    expect(r.matchTier).toBe('exact_sku')
    expect(r.matchedProduct?.id).toBe('p1')
    expect(r.decision).toBe('allow')

    const r2 = evaluateGwsProductRule(cfg([product()]), { url: `${URL_R}?q=1`, condition: 'New', unitPrice: 600 })
    expect(r2.matchTier).toBe('exact_sku')
  })

  it('Tier 2: base ID matches across condition suffixes', () => {
    const rules = cfg([product()]) // saved with ...R
    for (const sku of ['GWS194346195169N', 'GWS194346195169']) {
      const r = evaluateGwsProductRule(rules, { sku, condition: 'New', unitPrice: 650 })
      expect(r.matchTier).toBe('base_id')
      expect(r.matchedProduct?.id).toBe('p1')
      expect(r.decision).toBe('allow')
    }
  })

  it('Tier 2: derives base id from sku/url when product.baseId is missing', () => {
    const r = evaluateGwsProductRule(cfg([product({ baseId: null, sku: null })]), {
      url: 'https://gowholesale.com/p/x/GWS194346195169N', condition: 'New', unitPrice: 1,
    })
    expect(r.matchTier).toBe('base_id')
  })

  it('Tier 3: case-insensitive title / keyword fallback (both directions)', () => {
    const p = product({ sku: null, baseId: null, url: null, title: '  iPhone 15 Pro ' })
    const r = evaluateGwsProductRule(cfg([p]), { title: 'Apple IPHONE 15 PRO 128GB Natural Titanium', condition: 'New', unitPrice: 1 })
    expect(r.matchTier).toBe('title')
    expect(r.matchedProduct?.id).toBe('p1')

    const r2 = evaluateGwsProductRule(cfg([product({ sku: null, baseId: null, url: null, title: 'Apple iPhone 15 Pro 128GB Natural' })]),
      { title: 'iphone 15 pro', condition: 'New', unitPrice: 1 })
    expect(r2.matchTier).toBe('title')
  })

  it('precedence: exact SKU > base ID > title', () => {
    const titleP = product({ id: 'title', sku: null, baseId: null, url: null, title: 'iPhone 15 Pro' })
    const baseP = product({ id: 'base', sku: 'GWS194346195169R', baseId: '194346195169', url: null })
    const exactP = product({ id: 'exact', sku: 'GWS194346195169N', baseId: '194346195169', url: null })
    const rules = cfg([titleP, baseP, exactP])

    const exact = matchGwsProduct(rules.products, { sku: 'GWS194346195169N', title: 'iPhone 15 Pro 128GB' })
    expect(exact).toMatchObject({ tier: 'exact_sku', product: { id: 'exact' } })

    const base = matchGwsProduct([titleP, baseP], { sku: 'GWS194346195169U', title: 'iPhone 15 Pro 128GB' })
    expect(base).toMatchObject({ tier: 'base_id', product: { id: 'base' } })

    const title = matchGwsProduct([titleP, baseP], { sku: 'GWS999U', title: 'iPhone 15 Pro 128GB' })
    expect(title).toMatchObject({ tier: 'title', product: { id: 'title' } })
  })

  it('unmatched product → skip with null matchedProduct', () => {
    const r = evaluateGwsProductRule(cfg([product()]), { sku: 'GWS000N', title: 'Galaxy S24', condition: 'New', unitPrice: 1 })
    expect(r).toMatchObject({ decision: 'skip', status: 'unmatched', matchedProduct: null, matchTier: null })
    expect(r.reason).toMatch(/no watched product/i)
  })

  it('empty title never matches everything', () => {
    const r = evaluateGwsProductRule(cfg([product({ sku: null, baseId: null, url: null })]), { title: '  ', condition: 'New', unitPrice: 1 })
    expect(r.status).toBe('unmatched')
  })
})

describe('evaluateGwsProductRule — decisions', () => {
  const rules = cfg([product()])
  const base = { sku: 'GWS194346195169R' }

  it('matches condition case-insensitively and trimmed', () => {
    const r = evaluateGwsProductRule(rules, { ...base, condition: '  certified REFURBISHED ', unitPrice: 400 })
    expect(r).toMatchObject({
      decision: 'allow', status: 'added_to_cart', matchedCondition: 'Certified Refurbished', maxPrice: 500, maxQty: 5,
    })
  })

  it('allows price below and equal to the cap', () => {
    expect(evaluateGwsProductRule(rules, { ...base, condition: 'New', unitPrice: 699.99 }).decision).toBe('allow')
    const eq = evaluateGwsProductRule(rules, { ...base, condition: 'New', unitPrice: 700 })
    expect(eq).toMatchObject({ decision: 'allow', status: 'added_to_cart', maxPrice: 700 })
  })

  it('skips price above the cap', () => {
    const r = evaluateGwsProductRule(rules, { ...base, condition: 'New', unitPrice: 700.01 })
    expect(r).toMatchObject({ decision: 'skip', status: 'skipped_price_cap', maxPrice: 700, matchedCondition: 'New' })
    expect(r.matchedProduct?.id).toBe('p1')
  })

  it('skips a condition with no cap', () => {
    const r = evaluateGwsProductRule(rules, { ...base, condition: 'Used - Good', unitPrice: 1 })
    expect(r).toMatchObject({ decision: 'skip', status: 'skipped_condition', maxPrice: null })
    expect(evaluateGwsProductRule(rules, { ...base, condition: null, unitPrice: 1 }).status).toBe('skipped_condition')
  })

  it('skips a disabled product', () => {
    const r = evaluateGwsProductRule(cfg([product({ enabled: false })]), { ...base, condition: 'New', unitPrice: 1 })
    expect(r).toMatchObject({ decision: 'skip', status: 'skipped_disabled' })
    expect(r.matchedProduct?.id).toBe('p1')
  })

  it('skips everything when the global bot is disabled', () => {
    const r = evaluateGwsProductRule(cfg([product()], false), { ...base, condition: 'New', unitPrice: 1 })
    expect(r).toMatchObject({ decision: 'skip', status: 'skipped_disabled', matchedProduct: null })
  })

  it('returns maxQty null for Buy all', () => {
    const r = evaluateGwsProductRule(cfg([product({ maxQty: null })]), { ...base, condition: 'New', unitPrice: 1 })
    expect(r.maxQty).toBeNull()
  })
})

describe('Zod schemas', () => {
  it('product create: valid with defaults', () => {
    const r = gwsProductCreateSchema.safeParse({ title: '  iPhone 15 ', url: URL_R })
    expect(r.success).toBe(true)
    if (r.success) {
      expect(r.data.title).toBe('iPhone 15')
      expect(r.data.enabled).toBe(true)
      expect(r.data.conditionCaps).toEqual([])
    }
  })
  it('product create: coerces caps and blank text → null', () => {
    const r = gwsProductCreateSchema.safeParse({
      title: 'x', sku: '', notes: '  ', maxQty: null, conditionCaps: [{ condition: ' New ', maxPrice: '499.5' }],
    })
    expect(r.success).toBe(true)
    if (r.success) {
      expect(r.data.sku).toBeNull()
      expect(r.data.notes).toBeNull()
      expect(r.data.maxQty).toBeNull()
      expect(r.data.conditionCaps).toEqual([{ condition: 'New', maxPrice: 499.5 }])
    }
  })
  it('product create: rejects bad input', () => {
    expect(gwsProductCreateSchema.safeParse({}).success).toBe(false)
    expect(gwsProductCreateSchema.safeParse({ title: '   ' }).success).toBe(false)
    expect(gwsProductCreateSchema.safeParse({ title: 'x', maxQty: 0 }).success).toBe(false)
    expect(gwsProductCreateSchema.safeParse({ title: 'x', maxQty: 1.5 }).success).toBe(false)
    expect(gwsProductCreateSchema.safeParse({ title: 'x', conditionCaps: [{ condition: 'New', maxPrice: -1 }] }).success).toBe(false)
    expect(gwsProductCreateSchema.safeParse({ title: 'x', conditionCaps: [{ condition: '', maxPrice: 1 }] }).success).toBe(false)
    expect(gwsProductCreateSchema.safeParse({
      title: 'x', conditionCaps: [{ condition: 'New', maxPrice: 1 }, { condition: 'new', maxPrice: 2 }],
    }).success).toBe(false)
  })
  it('product update: partial, but not empty', () => {
    expect(gwsProductUpdateSchema.safeParse({ enabled: false }).success).toBe(true)
    expect(gwsProductUpdateSchema.safeParse({ maxQty: null }).success).toBe(true)
    expect(gwsProductUpdateSchema.safeParse({}).success).toBe(false)
    expect(gwsProductUpdateSchema.safeParse({ title: '' }).success).toBe(false)
  })
  it('condition cap schema', () => {
    expect(conditionCapSchema.safeParse({ condition: 'Open Box', maxPrice: 0 }).success).toBe(true)
    expect(conditionCapSchema.safeParse({ condition: 'Open Box', maxPrice: 'abc' }).success).toBe(false)
  })
  it('config update', () => {
    expect(gwsConfigUpdateSchema.safeParse({ enabled: false }).success).toBe(true)
    expect(gwsConfigUpdateSchema.safeParse({ enabled: 'false' }).success).toBe(false)
    expect(gwsConfigUpdateSchema.safeParse({}).success).toBe(false)
  })
  it('Nori run log POST', () => {
    const ok = gwsRunLogSchema.safeParse({
      productId: 'p1', productTitle: 'iPhone 15 Pro', sku: 'GWS194346195169R', condition: 'New',
      unitPrice: '650', qty: 2, status: 'added_to_cart', note: 'carted',
    })
    expect(ok.success).toBe(true)
    if (ok.success) expect(ok.data.unitPrice).toBe(650)
    expect(gwsRunLogSchema.safeParse({ productTitle: 'x', status: 'sold_out' }).success).toBe(true)
    expect(gwsRunLogSchema.safeParse({ productTitle: 'x', status: 'bogus' }).success).toBe(false)
    expect(gwsRunLogSchema.safeParse({ status: 'error' }).success).toBe(false)
    expect(gwsRunLogSchema.safeParse({ productTitle: 'x', status: 'error', qty: -1 }).success).toBe(false)
  })
})

describe('parseConditionCaps', () => {
  it('returns clean caps from stored Json, dropping junk', () => {
    expect(parseConditionCaps([{ condition: 'New', maxPrice: 1 }])).toEqual([{ condition: 'New', maxPrice: 1 }])
    expect(parseConditionCaps([{ condition: 'New', maxPrice: 1 }, { bad: true }])).toEqual([{ condition: 'New', maxPrice: 1 }])
    expect(parseConditionCaps(null)).toEqual([])
    expect(parseConditionCaps('nope')).toEqual([])
  })
})
