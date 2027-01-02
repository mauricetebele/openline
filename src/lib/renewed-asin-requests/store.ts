/**
 * Persistence for Renewed ASIN Requests and the blank UPC bank.
 * UPC assignment uses SELECT … FOR UPDATE SKIP LOCKED so two requests can
 * never receive the same code.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { fallbackNewTitle, resolveNewTitle } from './title'
import { parseUpcImport } from './upc'
import { buildRenewedAsinCaseMessage } from './case-message'
import {
  encodeAmazonMessageDetail,
  encodeSellerReplySentDetail,
  hasUnansweredAmazonReply,
  parseSellerReplySentDetail,
  RENEWED_ASIN_CONVERSATION_ACTIONS,
} from './conversation'
import {
  parseDifferences,
  type BlankUpcStatus,
  type RenewedAsinActor,
  type RenewedAsinDifference,
  type RenewedAsinRequestStatus,
} from './types'

type Tx = Prisma.TransactionClient

export interface RequestWriteInput {
  referenceAsin: string
  referenceTitle: string
  differences: RenewedAsinDifference[]
  notes?: string | null
  newTitle?: string | null
  status?: RenewedAsinRequestStatus
  newAsin?: string | null
  amazonCaseId?: string | null
  imagesFromAsin?: string | null
  internalSku?: string | null
  caseMessageDraft?: string | null
}

const requestInclude = {
  upc: true,
  events: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.RenewedAsinRequestInclude

export type RenewedAsinRequestRecord = Prisma.RenewedAsinRequestGetPayload<{ include: typeof requestInclude }>

async function appendEvent(
  tx: Tx | typeof prisma,
  requestId: string,
  actor: RenewedAsinActor,
  action: string,
  detail?: string | null,
) {
  return tx.renewedAsinRequestEvent.create({
    data: {
      requestId,
      actorType: actor.type,
      actorId: actor.id ?? null,
      actorLabel: actor.label,
      action,
      detail: detail ?? null,
    },
  })
}

async function lockAvailableUpc(tx: Tx, upcId?: string): Promise<{ id: string; upc: string } | null> {
  if (upcId) {
    const rows = await tx.$queryRaw<Array<{ id: string; upc: string }>>`
      SELECT id, upc FROM blank_upcs
      WHERE id = ${upcId} AND status = 'available'
      FOR UPDATE SKIP LOCKED
    `
    return rows[0] ?? null
  }
  const rows = await tx.$queryRaw<Array<{ id: string; upc: string }>>`
    SELECT id, upc FROM blank_upcs
    WHERE status = 'available'
    ORDER BY "createdAt" ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  `
  return rows[0] ?? null
}

async function assignUpcToRequest(
  tx: Tx,
  requestId: string,
  actor: RenewedAsinActor,
  upcId?: string,
  replaceExisting = false,
): Promise<string | null> {
  const current = await tx.blankUpc.findUnique({ where: { requestId } })
  if (current && !replaceExisting && (!upcId || current.id === upcId)) return current.upc
  if (current && upcId && current.id === upcId) return current.upc

  const picked = await lockAvailableUpc(tx, upcId)
  if (!picked) return current?.upc ?? null

  if (current) {
    await tx.blankUpc.update({
      where: { id: current.id },
      data: { status: 'available', requestId: null, assignedAt: null },
    })
    await appendEvent(tx, requestId, actor, 'upc_released', `Released UPC ${current.upc}`)
  }

  await tx.blankUpc.update({
    where: { id: picked.id },
    data: { status: 'assigned', requestId, assignedAt: new Date() },
  })
  await tx.renewedAsinRequest.update({
    where: { id: requestId },
    data: { assignedUpc: picked.upc },
  })
  await appendEvent(tx, requestId, actor, 'upc_assigned', `Assigned UPC ${picked.upc}`)
  return picked.upc
}

async function releaseUpc(tx: Tx, requestId: string, actor: RenewedAsinActor, reason: string) {
  const current = await tx.blankUpc.findUnique({ where: { requestId } })
  if (!current) return
  if (current.status === 'used') return
  await tx.blankUpc.update({
    where: { id: current.id },
    data: { status: 'available', requestId: null, assignedAt: null },
  })
  await tx.renewedAsinRequest.update({
    where: { id: requestId },
    data: { assignedUpc: null },
  })
  await appendEvent(tx, requestId, actor, 'upc_released', `${reason}: ${current.upc}`)
}

async function markUpcUsed(tx: Tx, requestId: string, actor: RenewedAsinActor) {
  const current = await tx.blankUpc.findUnique({ where: { requestId } })
  if (!current) return
  if (current.status === 'used') return
  await tx.blankUpc.update({
    where: { id: current.id },
    data: { status: 'used', usedAt: new Date() },
  })
  await appendEvent(tx, requestId, actor, 'upc_used', `UPC ${current.upc} marked used`)
}

export async function listRenewedAsinRequests(status?: string | null) {
  return prisma.renewedAsinRequest.findMany({
    where: status && status !== 'all' ? { status } : undefined,
    include: {
      upc: true,
      events: {
        where: { action: { in: ['note', ...RENEWED_ASIN_CONVERSATION_ACTIONS] } },
        orderBy: { createdAt: 'desc' },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  })
}

export async function getRenewedAsinRequest(id: string) {
  return prisma.renewedAsinRequest.findUnique({
    where: { id },
    include: requestInclude,
  })
}

export async function latestNoriJobForRequest(requestId: string) {
  return prisma.noriRequest.findFirst({
    where: {
      orderId: requestId,
      action: { in: ['renewed_asin_title', 'renewed_asin_submit', 'renewed_asin_refresh', 'renewed_asin_reply'] },
    },
    orderBy: { createdAt: 'desc' },
  })
}

export async function createRenewedAsinRequest(input: RequestWriteInput, actor: RenewedAsinActor) {
  const differences = parseDifferences(input.differences)
  const newTitle = resolveNewTitle({
    newTitle: input.newTitle,
    referenceTitle: input.referenceTitle,
    differences,
  })

  return prisma.$transaction(async (tx) => {
    const created = await tx.renewedAsinRequest.create({
      data: {
        status: input.status ?? 'draft',
        referenceAsin: input.referenceAsin,
        referenceTitle: input.referenceTitle,
        differences: differences as unknown as Prisma.InputJsonValue,
        notes: input.notes?.trim() || null,
        newTitle: newTitle || null,
        imagesFromAsin: input.imagesFromAsin ?? null,
        internalSku: input.internalSku ?? null,
        createdById: actor.id ?? null,
        createdByLabel: actor.label,
        updatedById: actor.id ?? null,
        updatedByLabel: actor.label,
      },
    })
    await appendEvent(tx, created.id, actor, 'created', `Created request for Reference ASIN ${input.referenceAsin}`)
    const upc = await assignUpcToRequest(tx, created.id, actor)
    if (!upc) {
      await appendEvent(tx, created.id, { type: 'system', label: 'System' }, 'upc_unavailable', 'No available UPC in the bank')
    }
    return tx.renewedAsinRequest.findUniqueOrThrow({ where: { id: created.id }, include: requestInclude })
  })
}

export async function updateRenewedAsinRequest(
  id: string,
  input: Partial<RequestWriteInput> & { note?: string | null },
  actor: RenewedAsinActor,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.renewedAsinRequest.findUnique({ where: { id } })
    if (!existing) return null

    const differences = input.differences ? parseDifferences(input.differences) : parseDifferences(existing.differences)
    const referenceTitle = input.referenceTitle ?? existing.referenceTitle
    const nextStatus = input.status ?? (existing.status as RenewedAsinRequestStatus)
    const newTitle = input.newTitle !== undefined
      ? (input.newTitle?.trim() || resolveNewTitle({ referenceTitle, differences }))
      : existing.newTitle

    const data: Prisma.RenewedAsinRequestUpdateInput = {
      updatedById: actor.id ?? null,
      updatedByLabel: actor.label,
    }
    if (input.referenceAsin) data.referenceAsin = input.referenceAsin
    if (input.referenceTitle !== undefined) data.referenceTitle = input.referenceTitle
    if (input.differences) data.differences = differences as unknown as Prisma.InputJsonValue
    if (input.notes !== undefined) data.notes = input.notes?.trim() || null
    if (input.newTitle !== undefined || !existing.newTitle) data.newTitle = newTitle || fallbackNewTitle(referenceTitle, differences) || null
    if (input.status) data.status = input.status
    if (input.newAsin !== undefined) data.newAsin = input.newAsin
    if (input.amazonCaseId !== undefined) data.amazonCaseId = input.amazonCaseId
    if (input.imagesFromAsin !== undefined) data.imagesFromAsin = input.imagesFromAsin
    if (input.internalSku !== undefined) data.internalSku = input.internalSku
    if (input.caseMessageDraft !== undefined) {
      const locked = Boolean(existing.caseMessageApproved?.trim() || existing.amazonCaseId?.trim())
        || existing.status === 'sending_to_amazon'
        || existing.status === 'submitted_to_amazon'
        || existing.status === 'awaiting_seller_reply'
        || existing.status === 'asin_created'
      if (!locked) data.caseMessageDraft = input.caseMessageDraft?.trim() || null
    }

    await tx.renewedAsinRequest.update({ where: { id }, data })

    if (input.status && input.status !== existing.status) {
      await appendEvent(tx, id, actor, 'status_changed', `${existing.status} → ${input.status}`)
    } else {
      await appendEvent(tx, id, actor, 'updated', 'Request fields updated')
    }
    if (input.note?.trim()) {
      await appendEvent(tx, id, actor, 'note', input.note.trim())
    }

    if (nextStatus === 'asin_created') {
      await markUpcUsed(tx, id, actor)
    } else if (nextStatus === 'rejected' && existing.status !== 'rejected') {
      await releaseUpc(tx, id, actor, 'Request rejected; UPC returned to the bank')
    } else if (existing.status === 'rejected' && nextStatus !== 'rejected') {
      await assignUpcToRequest(tx, id, actor)
    }

    return tx.renewedAsinRequest.findUniqueOrThrow({ where: { id }, include: requestInclude })
  })
}

export async function swapRequestUpc(requestId: string, actor: RenewedAsinActor, upcId?: string) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.renewedAsinRequest.findUnique({ where: { id: requestId } })
    if (!existing) return { ok: false as const, error: 'Request not found', status: 404 }
    if (existing.status === 'asin_created') {
      return { ok: false as const, error: 'Cannot swap a UPC after the ASIN is created', status: 409 }
    }
    const current = await tx.blankUpc.findUnique({ where: { requestId } })
    const assigned = await assignUpcToRequest(tx, requestId, actor, upcId, true)
    if (!assigned) return { ok: false as const, error: 'No available UPC to assign', status: 409 }
    if (current && assigned === current.upc && !upcId) {
      return { ok: false as const, error: 'No other available UPC to swap to', status: 409 }
    }
    const request = await tx.renewedAsinRequest.findUniqueOrThrow({ where: { id: requestId }, include: requestInclude })
    return { ok: true as const, request }
  })
}

export async function applyNoriRequestPatch(
  id: string,
  patch: {
    proposedTitle?: string | null
    status?: RenewedAsinRequestStatus
    newAsin?: string | null
    amazonCaseId?: string | null
    note?: string | null
    noriRequestId?: string | null
    noriStatus?: 'done' | 'error'
    noriResult?: string | null
    amazonMessage?: { body: string; receivedAt: string } | null
    sellerReplySent?: { eventId: string; sentAt: string } | null
  },
) {
  const actor: RenewedAsinActor = { type: 'nori', label: 'Nori' }
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.renewedAsinRequest.findUnique({ where: { id } })
    if (!existing) return null

    const data: Prisma.RenewedAsinRequestUpdateInput = {
      updatedByLabel: 'Nori',
    }
    if (patch.proposedTitle !== undefined) {
      const proposed = patch.proposedTitle?.trim() || null
      data.proposedTitle = proposed
      if (proposed && (!existing.newTitle || existing.newTitle === existing.proposedTitle || existing.newTitle === fallbackNewTitle(existing.referenceTitle, parseDifferences(existing.differences)))) {
        data.newTitle = proposed
      }
    }
    if (patch.status) data.status = patch.status
    if (patch.newAsin !== undefined) data.newAsin = patch.newAsin
    if (patch.amazonCaseId !== undefined) data.amazonCaseId = patch.amazonCaseId
    if (
      !patch.status
      && patch.amazonCaseId?.trim()
      && existing.status === 'sending_to_amazon'
    ) {
      data.status = 'submitted_to_amazon'
    }

    await tx.renewedAsinRequest.update({ where: { id }, data })

    if (patch.proposedTitle?.trim()) {
      await appendEvent(tx, id, actor, 'nori_title', patch.proposedTitle.trim())
    }
    const recordedStatus = (typeof data.status === 'string' ? data.status : patch.status) ?? existing.status
    if (recordedStatus !== existing.status) {
      await appendEvent(tx, id, actor, 'status_changed', `${existing.status} → ${recordedStatus}`)
    }
    if (patch.newAsin) {
      await appendEvent(tx, id, actor, 'new_asin', patch.newAsin)
    }
    if (patch.amazonCaseId) {
      await appendEvent(tx, id, actor, 'amazon_case', patch.amazonCaseId)
    }
    if (patch.note?.trim()) {
      await appendEvent(tx, id, actor, 'note', patch.note.trim())
    }
    if (patch.amazonMessage) {
      await appendEvent(
        tx,
        id,
        actor,
        'amazon_message',
        encodeAmazonMessageDetail(patch.amazonMessage.body, patch.amazonMessage.receivedAt),
      )
    }
    if (patch.sellerReplySent) {
      const alreadySent = (await tx.renewedAsinRequestEvent.findMany({
        where: { requestId: id, action: 'seller_reply_sent' },
        select: { detail: true },
      })).some(ev => parseSellerReplySentDetail(ev.detail)?.eventId === patch.sellerReplySent?.eventId)
      if (!alreadySent) {
        await appendEvent(
          tx,
          id,
          actor,
          'seller_reply_sent',
          encodeSellerReplySentDetail(patch.sellerReplySent.eventId, patch.sellerReplySent.sentAt),
        )
      }
    }

    const nextStatus = (typeof data.status === 'string' ? data.status : patch.status) ?? existing.status
    if (nextStatus === 'asin_created') await markUpcUsed(tx, id, actor)
    if (nextStatus === 'rejected' && existing.status !== 'rejected') {
      await releaseUpc(tx, id, actor, 'Request rejected; UPC returned to the bank')
    }

    return tx.renewedAsinRequest.findUniqueOrThrow({ where: { id }, include: requestInclude })
  })

  if (updated && patch.noriRequestId) {
    const job = await prisma.noriRequest.findUnique({ where: { id: patch.noriRequestId } })
    if (job && job.orderId === id) {
      await prisma.noriRequest.update({
        where: { id: job.id },
        data: {
          status: patch.noriStatus ?? 'done',
          result: (patch.noriResult ?? patch.proposedTitle ?? patch.note ?? job.result)?.slice(0, 10000) ?? null,
        },
      })
    }
  }

  return updated
}

export async function listBlankUpcs(status?: string | null) {
  return prisma.blankUpc.findMany({
    where: status && status !== 'all' ? { status } : undefined,
    include: { request: { select: { id: true, referenceAsin: true, status: true, newTitle: true } } },
    orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
    take: 2000,
  })
}

export async function availableUpcCount(): Promise<number> {
  return prisma.blankUpc.count({ where: { status: 'available' } })
}

export async function importBlankUpcs(text: string, actor: RenewedAsinActor) {
  const parsed = parseUpcImport(text)
  const existing = parsed.valid.length
    ? await prisma.blankUpc.findMany({ where: { upc: { in: parsed.valid } }, select: { upc: true } })
    : []
  const existingSet = new Set(existing.map(r => r.upc))
  const toInsert = parsed.valid.filter(upc => !existingSet.has(upc))
  const duplicatesInBank = parsed.valid.filter(upc => existingSet.has(upc))

  if (toInsert.length) {
    await prisma.blankUpc.createMany({
      data: toInsert.map(upc => ({
        upc,
        status: 'available',
        importedBy: actor.label,
      })),
      skipDuplicates: true,
    })
  }

  return {
    imported: toInsert.length,
    duplicatesInBank,
    duplicatesInFile: parsed.duplicatesInFile,
    invalid: parsed.invalid,
    available: await availableUpcCount(),
  }
}

export async function voidBlankUpc(id: string, actor: RenewedAsinActor, reason?: string | null) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; upc: string; status: string; requestId: string | null }>>`
      SELECT id, upc, status, "requestId" FROM blank_upcs WHERE id = ${id} FOR UPDATE
    `
    const row = rows[0]
    if (!row) return { ok: false as const, error: 'UPC not found', status: 404 }
    if (row.status === 'used') return { ok: false as const, error: 'Used UPCs cannot be voided', status: 409 }
    if (row.status === 'void') return { ok: true as const, upc: await tx.blankUpc.findUniqueOrThrow({ where: { id } }) }

    if (row.requestId) {
      await tx.renewedAsinRequest.update({
        where: { id: row.requestId },
        data: { assignedUpc: null },
      })
      await appendEvent(tx, row.requestId, actor, 'upc_voided', `UPC ${row.upc} voided`)
    }

    const upc = await tx.blankUpc.update({
      where: { id },
      data: {
        status: 'void',
        requestId: null,
        assignedAt: null,
        voidedAt: new Date(),
        voidReason: reason?.trim() || null,
      },
    })
    return { ok: true as const, upc }
  })
}

export function serializeRequest(row: RenewedAsinRequestRecord | (Omit<RenewedAsinRequestRecord, 'events'> & { events?: RenewedAsinRequestRecord['events'] })) {
  const events = row.events ?? []
  const differences = parseDifferences(row.differences)
  return {
    ...row,
    differences,
    events,
    unansweredAmazonReply: hasUnansweredAmazonReply(events),
    caseMessageTemplate: buildRenewedAsinCaseMessage({
      referenceAsin: row.referenceAsin,
      referenceTitle: row.referenceTitle,
      differences,
      newTitle: row.newTitle,
      assignedUpc: row.assignedUpc,
      imagesFromAsin: row.imagesFromAsin,
      notes: row.notes,
    }),
  }
}

export async function getSellerReplyRequestedEvent(requestId: string, eventId: string) {
  return prisma.renewedAsinRequestEvent.findFirst({
    where: { id: eventId, requestId, action: 'seller_reply_requested' },
  })
}

export async function requestSellerReply(
  requestId: string,
  message: string,
  actor: RenewedAsinActor,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.renewedAsinRequest.findUnique({ where: { id: requestId } })
    if (!existing) return { ok: false as const, error: 'Request not found', status: 404 }
    if (!existing.amazonCaseId?.trim()) {
      return { ok: false as const, error: 'Amazon case ID is required to reply', status: 400 }
    }

    const event = await appendEvent(tx, requestId, actor, 'seller_reply_requested', message)
    await tx.renewedAsinRequest.update({
      where: { id: requestId },
      data: {
        updatedById: actor.id ?? null,
        updatedByLabel: actor.label,
      },
    })
    const request = await tx.renewedAsinRequest.findUniqueOrThrow({ where: { id: requestId }, include: requestInclude })
    return { ok: true as const, request, event }
  })
}

export async function saveCaseMessageDraft(
  requestId: string,
  draft: string | null,
  actor: RenewedAsinActor,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.renewedAsinRequest.findUnique({ where: { id: requestId } })
    if (!existing) return { ok: false as const, error: 'Request not found', status: 404 }
    if (existing.caseMessageApproved?.trim() || existing.amazonCaseId?.trim()) {
      return { ok: false as const, error: 'The case message is locked after approval', status: 409 }
    }
    if (
      existing.status === 'sending_to_amazon'
      || existing.status === 'submitted_to_amazon'
      || existing.status === 'awaiting_seller_reply'
      || existing.status === 'asin_created'
    ) {
      return { ok: false as const, error: 'The case message is locked after submission', status: 409 }
    }

    await tx.renewedAsinRequest.update({
      where: { id: requestId },
      data: {
        caseMessageDraft: draft?.trim() || null,
        updatedById: actor.id ?? null,
        updatedByLabel: actor.label,
      },
    })
    await appendEvent(tx, requestId, actor, 'case_message_draft', 'Saved Amazon case message draft')
    const request = await tx.renewedAsinRequest.findUniqueOrThrow({ where: { id: requestId }, include: requestInclude })
    return { ok: true as const, request }
  })
}

export async function approveCaseMessageAndMarkSending(
  requestId: string,
  approvedMessage: string,
  actor: RenewedAsinActor,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.renewedAsinRequest.findUnique({ where: { id: requestId } })
    if (!existing) return { ok: false as const, error: 'Request not found', status: 404 }
    if (existing.amazonCaseId?.trim()) {
      return { ok: false as const, error: 'This request already has an Amazon case ID', status: 409 }
    }
    if (existing.status === 'asin_created') {
      return { ok: false as const, error: 'This request already has a created ASIN', status: 409 }
    }
    if (existing.status === 'sending_to_amazon') {
      return { ok: false as const, error: 'This request is already being sent to Amazon', status: 409 }
    }
    if (
      existing.caseMessageApproved?.trim()
      && (existing.status === 'submitted_to_amazon' || existing.status === 'awaiting_seller_reply')
    ) {
      return { ok: false as const, error: 'This request was already submitted to Amazon', status: 409 }
    }
    if (!existing.assignedUpc) {
      return { ok: false as const, error: 'Assign a UPC before submitting to Amazon', status: 400 }
    }
    if (!existing.newTitle?.trim()) {
      return { ok: false as const, error: 'Title for the Newly Created ASIN is required', status: 400 }
    }

    const approvedAt = new Date()
    await tx.renewedAsinRequest.update({
      where: { id: requestId },
      data: {
        caseMessageDraft: approvedMessage,
        caseMessageApproved: approvedMessage,
        caseMessageApprovedAt: approvedAt,
        caseMessageApprovedBy: actor.label,
        status: 'sending_to_amazon',
        updatedById: actor.id ?? null,
        updatedByLabel: actor.label,
      },
    })
    if (existing.status !== 'sending_to_amazon') {
      await appendEvent(tx, requestId, actor, 'status_changed', `${existing.status} → sending_to_amazon`)
    }
    await appendEvent(tx, requestId, actor, 'case_message_approved', 'Approved Amazon case message')
    const request = await tx.renewedAsinRequest.findUniqueOrThrow({ where: { id: requestId }, include: requestInclude })
    return { ok: true as const, request, previousStatus: existing.status }
  })
}

export async function revertFailedCaseSend(
  requestId: string,
  previousStatus: string,
  actor: RenewedAsinActor,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.renewedAsinRequest.findUnique({ where: { id: requestId } })
    if (!existing) return null
    if (existing.amazonCaseId?.trim()) {
      return tx.renewedAsinRequest.findUniqueOrThrow({ where: { id: requestId }, include: requestInclude })
    }
    const restoreStatus = previousStatus === 'sending_to_amazon' ? 'ready' : previousStatus
    await tx.renewedAsinRequest.update({
      where: { id: requestId },
      data: {
        status: restoreStatus,
        caseMessageApproved: null,
        caseMessageApprovedAt: null,
        caseMessageApprovedBy: null,
        updatedById: actor.id ?? null,
        updatedByLabel: actor.label,
      },
    })
    if (existing.status !== restoreStatus) {
      await appendEvent(tx, requestId, actor, 'status_changed', `${existing.status} → ${restoreStatus}`)
    }
    await appendEvent(tx, requestId, actor, 'case_message_send_failed', 'Could not dispatch Nori; approval unlocked for retry')
    return tx.renewedAsinRequest.findUniqueOrThrow({ where: { id: requestId }, include: requestInclude })
  })
}

export async function appendNoriDispatchEvent(
  requestId: string,
  actorLabel: string,
  action: string,
  result: { ok: boolean; request?: { id: string } | null; error?: string },
  actorId?: string | null,
) {
  const actor: RenewedAsinActor = { type: 'user', id: actorId ?? null, label: actorLabel }
  if (result.ok) {
    await appendEvent(prisma, requestId, actor, 'nori_dispatched', `${action} job ${result.request?.id ?? ''}`.trim())
  } else {
    await appendEvent(prisma, requestId, actor, 'nori_dispatch_error', result.error ?? 'Could not reach Nori')
  }
}

export type { BlankUpcStatus }
