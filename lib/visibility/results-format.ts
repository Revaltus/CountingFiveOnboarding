// Display helpers for the Results layer (client-safe, pure).
import { AHEAD_THRESHOLD_PCT, type ResultMetric, type ResultsLayer } from './results-types'

export type Direction = 'up' | 'down' | 'flat' | 'none'

export function monthLabel(month: string, style: 'long' | 'short' = 'long'): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleString('en-US', { month: style, timeZone: 'UTC' })
}

export function monthYear(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

export function formatValue(m: Pick<ResultMetric, 'format' | 'outOf'>, v: number | null): string {
  if (v == null) return '—'
  switch (m.format) {
    case 'percent':
      return `${v.toFixed(1)}%`
    case 'position':
      return v.toFixed(1)
    case 'ratio':
      return `${v} of ${m.outOf ?? '?'}`
    default:
      return Math.round(v).toLocaleString('en-US')
  }
}

const arrow = (d: Direction) => (d === 'up' ? '▲' : d === 'down' ? '▼' : '')

/** "▲ 44% vs baseline", or "no baseline". Up = better (lower-is-better already flipped). */
export function baselineDelta(m: ResultMetric): { text: string; dir: Direction } {
  if (m.changePct == null) return { text: 'no baseline', dir: 'none' }
  const c = m.changePct
  const dir: Direction = Math.abs(c) < 0.5 ? 'flat' : c > 0 ? 'up' : 'down'
  return { text: `${arrow(dir)} ${Math.abs(Math.round(c))}% vs baseline`.trim(), dir }
}

/**
 * Change vs the previous month. Small counts read better as an absolute
 * difference ("▲ 4"), larger ones as a percentage; percents as points.
 */
export function priorDelta(m: ResultMetric, priorMonth: string): { text: string; dir: Direction } | null {
  if (m.value == null || m.prior == null) return null
  const diff = m.value - m.prior
  const better = m.lowerIsBetter ? -diff : diff
  const dir: Direction = Math.abs(diff) < 1e-9 ? 'flat' : better > 0 ? 'up' : 'down'
  const vs = `vs ${monthLabel(priorMonth, 'short')}`
  if (dir === 'flat') return { text: `same as ${monthLabel(priorMonth, 'short')}`, dir }
  let amount: string
  if (m.format === 'percent') amount = `${Math.abs(diff).toFixed(1)} pts`
  else if (m.format === 'position') amount = Math.abs(diff).toFixed(1)
  else if (m.format === 'ratio' || m.prior < 50) amount = Math.abs(Math.round(diff)).toLocaleString('en-US')
  else amount = m.prior === 0 ? Math.abs(Math.round(diff)).toLocaleString('en-US') : `${Math.abs(Math.round((diff / m.prior) * 100))}%`
  return { text: `${arrow(dir)} ${amount} ${vs}`, dir }
}

export type Standing = 'ahead' | 'same' | 'behind' | 'none'

export function standingOf(changePct: number | null): Standing {
  if (changePct == null) return 'none'
  if (changePct > AHEAD_THRESHOLD_PCT) return 'ahead'
  if (changePct < -AHEAD_THRESHOLD_PCT) return 'behind'
  return 'same'
}

export const STANDING_LABEL: Record<Standing, string> = {
  ahead: 'Ahead of baseline',
  same: 'About the same as baseline',
  behind: 'Below baseline',
  none: 'No baseline yet',
}

/** The arc's outside label in Results mode: the change, or the value when there's no baseline. */
export function arcLabel(m: ResultMetric | null): string {
  if (!m) return '—'
  if (m.changePct == null) return formatValue(m, m.value)
  const c = Math.round(m.changePct)
  return `${c > 0 ? '▲' : c < 0 ? '▼' : ''} ${Math.abs(c)}%`.trim()
}

/** Narrow the stored jsonb to a Results layer (null for site-only reports or an unknown version). */
export function asResultsLayer(raw: unknown): ResultsLayer | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<ResultsLayer>
  if (r.version !== 1 || typeof r.month !== 'string' || !r.audiences || typeof r.audiences !== 'object') return null
  return r as ResultsLayer
}
