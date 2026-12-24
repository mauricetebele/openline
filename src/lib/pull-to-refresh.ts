/** Pure helpers for the mobile pull-to-refresh gesture. */

export const PTR_THRESHOLD_PX = 68
export const PTR_MAX_PULL_PX = 112
export const PTR_RESISTANCE = 0.46
export const PTR_DIRECTION_SLOP_PX = 8
export const PTR_HOLD_PX = 56
export const PTR_MIN_SPIN_MS = 420

/** Rubber-band the raw finger travel into the distance the indicator follows. */
export function resistedPull(dy: number, resistance = PTR_RESISTANCE, max = PTR_MAX_PULL_PX): number {
  if (dy <= 0) return 0
  return Math.min(max, dy * resistance)
}

export function shouldCommitRefresh(pullPx: number, threshold = PTR_THRESHOLD_PX): boolean {
  return pullPx >= threshold
}

/** After a small movement, decide whether this gesture is a horizontal swipe. */
export function isHorizontalSwipe(dx: number, dy: number, slop = PTR_DIRECTION_SLOP_PX): boolean {
  return Math.abs(dx) > slop && Math.abs(dx) > Math.abs(dy)
}

export function isDownwardPull(dx: number, dy: number, slop = PTR_DIRECTION_SLOP_PX): boolean {
  return dy > slop && dy >= Math.abs(dx)
}

export function pullProgress(pullPx: number, threshold = PTR_THRESHOLD_PX): number {
  if (threshold <= 0) return 1
  return Math.max(0, Math.min(1, pullPx / threshold))
}
