/**
 * ActiveSheets database helpers. Every query is wrapped so a missing table
 * (SQL not yet applied on production) returns a controlled error instead of
 * crashing the route.
 */
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import type { AuthUser } from '@/lib/get-auth-user'
import {
  canUseActiveSheets,
  isActiveSheetsUnavailableError,
  SETUP_REQUIRED_MESSAGE,
  sheetAccessForUser,
  type ActiveSheetAccess,
  type SheetAccessInput,
} from '@/lib/active-sheets'

export function setupRequiredResponse() {
  return NextResponse.json(
    { error: SETUP_REQUIRED_MESSAGE, setupRequired: true },
    { status: 503 },
  )
}

export async function withActiveSheetsDb<T>(
  fn: () => Promise<T>,
): Promise<T | NextResponse> {
  try {
    return await fn()
  } catch (err) {
    if (isActiveSheetsUnavailableError(err)) return setupRequiredResponse()
    throw err
  }
}

export function forbidIfCannotUse(user: AuthUser): NextResponse | null {
  if (!canUseActiveSheets(user)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  return null
}

export async function loadSheetAccess(sheetId: string): Promise<(SheetAccessInput & {
  id: string
  name: string
  lastEditedById: string | null
  lastEditedAt: Date
  version: number
  rowCount: number
  colCount: number
  snapshot: string | null
  createdAt: Date
  updatedAt: Date
  owner: { id: string; name: string; email: string }
  lastEditedBy: { id: string; name: string } | null
}) | null> {
  const sheet = await prisma.activeSheet.findUnique({
    where: { id: sheetId },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      lastEditedBy: { select: { id: true, name: true } },
      shares: { select: { userId: true, permission: true } },
    },
  })
  if (!sheet) return null
  return {
    id: sheet.id,
    name: sheet.name,
    ownerId: sheet.ownerId,
    lastEditedById: sheet.lastEditedById,
    lastEditedAt: sheet.lastEditedAt,
    version: sheet.version,
    rowCount: sheet.rowCount,
    colCount: sheet.colCount,
    snapshot: sheet.snapshot,
    createdAt: sheet.createdAt,
    updatedAt: sheet.updatedAt,
    owner: sheet.owner,
    lastEditedBy: sheet.lastEditedBy,
    shares: sheet.shares.map((s) => ({ userId: s.userId, permission: s.permission })),
  }
}

export function accessOrError(
  userId: string,
  sheet: SheetAccessInput | null,
): { access: ActiveSheetAccess } | NextResponse {
  if (!sheet) return NextResponse.json({ error: 'Sheet not found' }, { status: 404 })
  const access = sheetAccessForUser(userId, sheet)
  if (!access) return NextResponse.json({ error: 'Sheet not found' }, { status: 404 })
  return { access }
}

export async function touchPresence(sheetId: string, userId: string): Promise<void> {
  await prisma.activeSheetPresence.upsert({
    where: { sheetId_userId: { sheetId, userId } },
    update: { lastSeenAt: new Date() },
    create: { sheetId, userId, lastSeenAt: new Date() },
  })
}

export async function bumpSheet(
  sheetId: string,
  userId: string,
  data: { version?: number; rowCount?: number; colCount?: number; name?: string } = {},
) {
  return prisma.activeSheet.update({
    where: { id: sheetId },
    data: {
      ...data,
      lastEditedById: userId,
      lastEditedAt: new Date(),
    },
  })
}
