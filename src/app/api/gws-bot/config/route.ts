/**
 * PATCH /api/gws-bot/config — global ON/OFF switch. Body: { enabled: boolean }
 * Upserts the singleton gws_bot_config row (id = "default").
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { formatZodError, gwsConfigUpdateSchema } from '@/lib/gws-bot'
import { GWS_BOT_CONFIG_ID } from '@/lib/gws-bot-server'

export const dynamic = 'force-dynamic'

export async function PATCH(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  const parsed = gwsConfigUpdateSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: formatZodError(parsed.error) }, { status: 400 })

  const updatedBy = user.name || user.email
  try {
    const row = await prisma.gwsBotConfig.upsert({
      where: { id: GWS_BOT_CONFIG_ID },
      create: { id: GWS_BOT_CONFIG_ID, enabled: parsed.data.enabled, updatedBy },
      update: { enabled: parsed.data.enabled, updatedBy },
    })
    return NextResponse.json({ ok: true, enabled: row.enabled, updatedAt: row.updatedAt.toISOString(), updatedBy: row.updatedBy })
  } catch (err) {
    console.error('[gws-bot] config PATCH failed', err)
    return NextResponse.json({ error: 'Failed to update GWS Bot config' }, { status: 500 })
  }
}
