/**
 * POST /api/renewed-asin-lookup
 * Body: { productId: string } or { productIds: string[] } (max 25)
 *
 * Looks up the Amazon Renewed catalog ASIN for each internal product.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { SpApiClient } from '@/lib/amazon/sp-api'
import { lookupRenewedAsin } from '@/lib/renewed-asin/lookup'
import { createAnthropicMatchClient, resolveAnthropicKey } from '@/lib/renewed-asin/llm'
import { isMissingCredentialsError } from '@/lib/renewed-asin/catalog'
import { RENEWED_ASIN_BATCH_CAP, RENEWED_ASIN_MARKETPLACE_ID } from '@/lib/renewed-asin/types'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const bodySchema = z.object({
  productId: z.string().min(1).optional(),
  productIds: z.array(z.string().min(1)).max(RENEWED_ASIN_BATCH_CAP).optional(),
}).refine(b => !!b.productId || (b.productIds && b.productIds.length > 0), {
  message: 'productId or productIds is required',
})

function missingSpApiEnv(): string | null {
  if (!process.env.AMAZON_CLIENT_ID || !process.env.AMAZON_CLIENT_SECRET) {
    return 'Amazon SP-API credentials are missing (AMAZON_CLIENT_ID / AMAZON_CLIENT_SECRET).'
  }
  return null
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
  }

  const ids = Array.from(new Set([
    ...(parsed.data.productId ? [parsed.data.productId] : []),
    ...(parsed.data.productIds ?? []),
  ]))
  if (ids.length > RENEWED_ASIN_BATCH_CAP) {
    return NextResponse.json({ error: `Select at most ${RENEWED_ASIN_BATCH_CAP} products per run.` }, { status: 400 })
  }

  const envErr = missingSpApiEnv()
  if (envErr) return NextResponse.json({ error: envErr }, { status: 503 })

  const account = await prisma.amazonAccount.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
  })
  if (!account) {
    return NextResponse.json({ error: 'No active Amazon account is connected. Connect one in Settings.' }, { status: 503 })
  }

  const products = await prisma.product.findMany({
    where: { id: { in: ids }, archivedAt: null },
    select: { id: true, sku: true, description: true },
  })
  const byId = new Map(products.map(p => [p.id, p]))
  const missing = ids.filter(id => !byId.has(id))
  if (products.length === 0) {
    return NextResponse.json({ error: 'No matching products found.' }, { status: 404 })
  }

  const apiKey = await resolveAnthropicKey()
  const llm = apiKey ? createAnthropicMatchClient(apiKey) : null
  const catalog = new SpApiClient(account.id, { deadlineMs: Date.now() + 270_000 })

  const results = []
  try {
    for (const id of ids) {
      const product = byId.get(id)
      if (!product) {
        results.push({
          productId: id,
          sku: '',
          description: '',
          status: 'error',
          match: null,
          runnerUps: [],
          queries: [],
          candidateCount: 0,
          error: 'Product not found or archived.',
          warning: null,
        })
        continue
      }
      results.push(await lookupRenewedAsin(product, {
        catalog,
        llm,
        marketplaceId: RENEWED_ASIN_MARKETPLACE_ID,
      }))
    }
  } catch (err) {
    if (isMissingCredentialsError(err)) {
      return NextResponse.json({
        error: 'Amazon SP-API credentials could not be used. Check the connected seller account and LWA keys.',
      }, { status: 503 })
    }
    console.error('[renewed-asin-lookup]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Renewed ASIN lookup failed.' }, { status: 500 })
  }

  return NextResponse.json({
    marketplaceId: RENEWED_ASIN_MARKETPLACE_ID,
    aiConfigured: !!llm,
    missingProductIds: missing,
    results,
  })
}
