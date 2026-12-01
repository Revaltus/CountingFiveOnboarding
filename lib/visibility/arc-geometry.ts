// Radius of an audience's numbered dot: plotted by score along the band, from
// the inner edge (0) to the outer edge (100), inset by the dot's radius so it
// never leaves the band. A missing score sits at the band's midpoint.
export function scoreDotRadius(score: number | null, rIn: number, rOut: number, dotR: number): number {
  const lo = rIn + dotR
  const hi = rOut - dotR
  if (score === null || !Number.isFinite(score)) return (lo + hi) / 2
  const t = Math.min(100, Math.max(0, score)) / 100
  return lo + t * (hi - lo)
}

/**
 * Results mode: where a change vs baseline sits along the band (0 = inner
 * edge, 1 = outer). Inner ring = below baseline (−60%…−10%), middle ring =
 * about the same (±10%), outer ring = ahead (+10%…+150%, capped). No baseline
 * (null) sits at the middle of the band.
 */
export function changeRingT(changePct: number | null): number {
  if (changePct == null || !Number.isFinite(changePct)) return 0.5
  const c = changePct
  if (c < -10) return (Math.max(0, (c + 60) / 50)) / 3
  if (c <= 10) return 1 / 3 + (c + 10) / 20 / 3
  return 2 / 3 + Math.min(1, (c - 10) / 140) / 3
}

/** Radius for a 0..1 position along the band, inset by the dot radius. */
export function bandRadius(t: number, rIn: number, rOut: number, dotR: number): number {
  const lo = rIn + dotR
  const hi = rOut - dotR
  return lo + Math.min(1, Math.max(0, t)) * (hi - lo)
}
