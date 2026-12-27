/**
 * Server-only GWS Bot data access shared by /api/gws-bot/* and /api/nori/gws-bot*.
 */
import type { GwsBotProduct, GwsBotRunLog } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { parseConditionCaps, type GwsBotProductRule } from '@/lib/gws-bot'

export const GWS_BOT_CONFIG_ID = 'default'

export type GwsBotProductDto = GwsBotProductRule & { createdAt: string; updatedAt: string }

export function toProductDto(p: GwsBotProduct): GwsBotProductDto {
  return {
    id: p.id,
    title: p.title,
    sku: p.sku,
    baseId: p.baseId,
    url: p.url,
    maxQty: p.maxQty,
    enabled: p.enabled,
    notes: p.notes,
    conditionCaps: parseConditionCaps(p.conditionCaps),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  }
}

/** Global config; defaults to enabled when the singleton row doesn't exist yet. */
export async function getGwsBotConfig(): Promise<{ enabled: boolean; updatedAt: string | null; updatedBy: string | null }> {
  const row = await prisma.gwsBotConfig.findUnique({ where: { id: GWS_BOT_CONFIG_ID } })
  return {
    enabled: row?.enabled ?? true,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: row?.updatedBy ?? null,
  }
}

export async function listGwsBotProducts(): Promise<GwsBotProductDto[]> {
  const rows = await prisma.gwsBotProduct.findMany({ orderBy: [{ createdAt: 'asc' }] })
  return rows.map(toProductDto)
}

export async function listGwsBotLogs(limit = 50): Promise<GwsBotRunLog[]> {
  return prisma.gwsBotRunLog.findMany({ orderBy: { createdAt: 'desc' }, take: limit })
}

/** Parses ?limit= into 1..500 (default 50). */
export function parseLogLimit(raw: string | null): number {
  const n = Number.parseInt(raw ?? '', 10)
  if (!Number.isFinite(n) || n <= 0) return 50
  return Math.min(n, 500)
}
