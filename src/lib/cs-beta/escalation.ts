/**
 * CS Beta escalate-to-admin helpers. Note validation is shared by the client
 * and the escalate API so an empty reason is rejected in both places.
 */
export const CS_BETA_ESCALATION_NOTE_MAX = 4000

export function parseEscalationNote(value: unknown): { ok: true; note: string } | { ok: false; error: string } {
  if (typeof value !== 'string') {
    return { ok: false, error: 'A note explaining why this thread is being escalated is required.' }
  }
  const note = value.trim()
  if (!note) {
    return { ok: false, error: 'A note explaining why this thread is being escalated is required.' }
  }
  if (note.length > CS_BETA_ESCALATION_NOTE_MAX) {
    return { ok: false, error: `Escalation note must be ${CS_BETA_ESCALATION_NOTE_MAX} characters or fewer.` }
  }
  return { ok: true, note }
}

export function serializeEscalation(row: {
  id: string
  threadId: string
  note: string
  escalatedById: string
  escalatedByName: string
  escalatedByEmail: string
  archivedAt: Date | null
  archivedById: string | null
  archivedByName: string | null
  createdAt: Date
  thread?: {
    amazonOrderId: string | null
    buyerName: string | null
    buyerAlias: string
    subject: string | null
    summary: string | null
    status: string
    isSample: boolean
  }
}) {
  return {
    id: row.id,
    threadId: row.threadId,
    note: row.note,
    escalatedById: row.escalatedById,
    escalatedByName: row.escalatedByName,
    escalatedByEmail: row.escalatedByEmail,
    archivedAt: row.archivedAt,
    archivedById: row.archivedById,
    archivedByName: row.archivedByName,
    createdAt: row.createdAt,
    thread: row.thread
      ? {
          amazonOrderId: row.thread.amazonOrderId,
          buyerName: row.thread.buyerName,
          buyerAlias: row.thread.buyerAlias,
          subject: row.thread.subject,
          summary: row.thread.summary,
          status: row.thread.status,
          isSample: row.thread.isSample,
        }
      : undefined,
  }
}
