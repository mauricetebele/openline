/**
 * GET /api/cron/resume-label-batches
 *
 * Server-side safety net for label batches: resumes any batch that still has
 * work (PENDING batch, or RUNNING with non-terminal items) but has made no
 * progress recently — i.e. no live worker is driving it (browser closed, or a
 * /continue invocation hit its time budget and stopped). Guarantees large
 * batches finish without depending on the client's poll-and-re-trigger.
 *
 * Concurrency-safe: runLabelBatch claims each item atomically, so even if this
 * overlaps a client re-trigger, no label is bought twice.
 */
import { prisma } from '@/lib/prisma'
import { cronGet } from '@/lib/cron-handler'
import { runLabelBatch } from '@/lib/label-batch'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const IDLE_MS = 90_000 // only resume batches with no item activity for 90s
const MAX_AGE_MS = 24 * 60 * 60 * 1000 // never revive batches older than a day — abandoned, not resumable

export const GET = cronGet('resume-label-batches', async () => {
  const candidates = await prisma.labelBatch.findMany({
    where: {
      status: { in: ['PENDING', 'RUNNING'] },
      createdAt: { gte: new Date(Date.now() - MAX_AGE_MS) }, // only recent batches
      items:  { some: { status: { in: ['PENDING', 'RUNNING'] } } },
    },
    select: {
      id: true,
      status: true,
      createdAt: true,
      items: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 },
    },
    orderBy: { createdAt: 'asc' },
  })

  const cutoff = Date.now() - IDLE_MS
  for (const b of candidates) {
    // A PENDING batch has never been started — runLabelBatch sets RUNNING the moment
    // a worker picks it up, so PENDING means no worker ever did (e.g. the Auto Process
    // kickoff to /continue didn't land). Start it immediately; the 90s idle guard is
    // only to avoid piling onto a RUNNING batch a live worker is actively progressing.
    // (runLabelBatch claims items atomically, so an overlapping worker can't double-buy.)
    if (b.status === 'RUNNING') {
      const lastTouch = (b.items[0]?.updatedAt ?? b.createdAt).getTime()
      if (lastTouch >= cutoff) continue // a worker is actively progressing it — don't pile on
    }
    // runLabelBatch self-limits (~260s); handle one batch per tick so the cron
    // itself can't time out. Remaining idle batches are picked up next tick.
    await runLabelBatch(b.id)
    return { candidates: candidates.length, resumed: b.id }
  }

  return { candidates: candidates.length, resumed: null }
})
