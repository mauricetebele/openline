/**
 * Unit tests for the label finalize decision (src/lib/labels/save-upload.ts).
 * Reproduces 114-2068784-6389065: qty 2 shipped as ONE package ("1 OF 1").
 * No DB — prisma is mocked.
 */
jest.mock('@/lib/prisma', () => ({ prisma: {} }))
import { shouldFinalizeLabels, requiredLabelCount } from '@/lib/labels/save-upload'

describe('requiredLabelCount', () => {
  it('defaults to totalQty', () => expect(requiredLabelCount(2, null)).toBe(2))
  it('uses labelsNeeded, capped at totalQty', () => {
    expect(requiredLabelCount(2, 1)).toBe(1)
    expect(requiredLabelCount(2, 5)).toBe(2)
  })
})

describe('shouldFinalizeLabels', () => {
  it('keeps today’s behavior without labelsNeeded', () => {
    expect(shouldFinalizeLabels({ uploaded: 1, saved: 1, totalQty: 2, labelsNeeded: null })).toBe(false)
    expect(shouldFinalizeLabels({ uploaded: 2, saved: 1, totalQty: 2, labelsNeeded: null })).toBe(true)
    expect(shouldFinalizeLabels({ uploaded: 2, saved: 0, totalQty: 2, labelsNeeded: null })).toBe(false)
    expect(shouldFinalizeLabels({ uploaded: 0, saved: 0, totalQty: 0, labelsNeeded: null })).toBe(false)
  })
  it('finalizes qty 2 / one package with labelsNeeded 1', () => {
    expect(shouldFinalizeLabels({ uploaded: 1, saved: 1, totalQty: 2, labelsNeeded: 1 })).toBe(true)
  })
  it('finalizes a duplicate re-post when labelsNeeded is known and already met', () => {
    expect(shouldFinalizeLabels({ uploaded: 1, saved: 0, totalQty: 2, labelsNeeded: 1 })).toBe(true)
  })
  it('never finalizes with zero uploads or below the required count', () => {
    expect(shouldFinalizeLabels({ uploaded: 0, saved: 0, totalQty: 2, labelsNeeded: 1 })).toBe(false)
    expect(shouldFinalizeLabels({ uploaded: 1, saved: 1, totalQty: 3, labelsNeeded: 2 })).toBe(false)
  })
})
