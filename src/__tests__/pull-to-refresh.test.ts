import {
  isDownwardPull,
  isHorizontalSwipe,
  pullProgress,
  resistedPull,
  shouldCommitRefresh,
  PTR_MAX_PULL_PX,
  PTR_THRESHOLD_PX,
} from '@/lib/pull-to-refresh'

describe('pull-to-refresh helpers', () => {
  test('resisted pull ignores upward travel and caps at the max', () => {
    expect(resistedPull(-20)).toBe(0)
    expect(resistedPull(0)).toBe(0)
    expect(resistedPull(40)).toBeCloseTo(40 * 0.46)
    expect(resistedPull(10_000)).toBe(PTR_MAX_PULL_PX)
  })

  test('refresh commits only after the threshold', () => {
    expect(shouldCommitRefresh(PTR_THRESHOLD_PX - 1)).toBe(false)
    expect(shouldCommitRefresh(PTR_THRESHOLD_PX)).toBe(true)
  })

  test('direction lock prefers horizontal swipes and downward pulls', () => {
    expect(isHorizontalSwipe(20, 4)).toBe(true)
    expect(isHorizontalSwipe(4, 20)).toBe(false)
    expect(isDownwardPull(3, 18)).toBe(true)
    expect(isDownwardPull(3, -18)).toBe(false)
    expect(isDownwardPull(20, 10)).toBe(false)
  })

  test('progress is clamped between 0 and 1', () => {
    expect(pullProgress(0)).toBe(0)
    expect(pullProgress(PTR_THRESHOLD_PX / 2)).toBeCloseTo(0.5)
    expect(pullProgress(PTR_THRESHOLD_PX * 2)).toBe(1)
  })
})
