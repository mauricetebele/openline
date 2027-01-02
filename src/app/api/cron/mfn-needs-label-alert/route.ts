/**
 * GET /api/cron/mfn-needs-label-alert — Vercel Cron (every 12 hours).
 * Maintains a singleton alert counting MFN returns that still need a label.
 */
import { cronGet } from '@/lib/cron-handler'
import { refreshMfnNeedsLabelAlert } from '@/lib/mfn-needs-label-alert'

export const dynamic = 'force-dynamic'

export const GET = cronGet('mfn-needs-label-alert', async () => {
  const { count } = await refreshMfnNeedsLabelAlert()
  return { message: `${count} MFN return(s) need a label` }
})
