/**
 * GET /api/active-sheets/users — teammates who can be given access to a sheet.
 */
import { NextResponse } from 'next/server'
import { $Enums } from '@prisma/client'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { ACTIVE_SHEET_ROLES } from '@/lib/active-sheets'
import { forbidIfCannotUse } from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

const ROLE_ENUM = ACTIVE_SHEET_ROLES as unknown as $Enums.UserRole[]

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const users = await prisma.user.findMany({
    where: {
      id: { not: user.dbId },
      OR: [{ role: { in: ROLE_ENUM } }, { secondaryRoles: { hasSome: ROLE_ENUM } }],
    },
    select: { id: true, name: true, email: true },
    orderBy: { name: 'asc' },
  })
  return NextResponse.json({ users })
}
