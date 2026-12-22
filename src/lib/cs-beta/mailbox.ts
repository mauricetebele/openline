import { prisma } from '@/lib/prisma'
import { csBetaMailbox } from './send-gate'

export async function getCsBetaMailboxStatus() {
  const mailbox = csBetaMailbox()
  const account = await prisma.emailAccount.findFirst({
    where: { email: { equals: mailbox, mode: 'insensitive' } },
    select: { id: true, email: true, active: true, refreshTokenEnc: true, displayName: true },
  })
  if (!account) {
    return {
      mailbox,
      connected: false,
      reason: `Mailbox ${mailbox} is not connected in Openline Mail. Connect it under Mail before approved replies can be sent.`,
    }
  }
  if (!account.active || !account.refreshTokenEnc) {
    return {
      mailbox,
      connected: false,
      reason: `Mailbox ${mailbox} is connected but needs to be reconnected in Openline Mail before approved replies can be sent.`,
    }
  }
  return { mailbox, connected: true, reason: null, accountId: account.id, displayName: account.displayName, email: account.email }
}
