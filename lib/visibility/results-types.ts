// The Visibility Report's Results layer (measurement Phase C, mig 090):
// computed from stored monthly snapshots at run time and frozen on the report.
// Client-safe: types only.
import type { AudienceKey } from './types'

export type MetricFormat = 'count' | 'percent' | 'position' | 'ratio'
export type MetricSource = 'Search Console' | 'Google Analytics' | 'Bing' | 'AI check'

export interface ResultMetric {
  id: string
  label: string
  format: MetricFormat
  /** The report month's value. */
  value: number | null
  /** The month before (null when not captured). */
  prior: number | null
  /** Monthly average of the pre-launch months; null = no baseline. */
  baselineAvg: number | null
  /** % change vs baseline (sign already flipped for lower-is-better). */
  changePct: number | null
  lowerIsBetter?: boolean
  /** For 'ratio' metrics: the denominator shown as "3 of 10". */
  outOf?: number
  /** Up to 6 months ending with the report month. */
  series: Array<{ month: string; value: number | null }>
  source: MetricSource
  detail?: string
}

export interface AudienceResults {
  headline: ResultMetric | null
  metrics: ResultMetric[]
  note?: string
}

export interface ResultsLayer {
  version: 1
  month: string // YYYY-MM
  launchMonth: string
  /** Inclusive month range the baseline averages, per source that has one. */
  baselineRange: { from: string; to: string } | null
  audiences: Record<AudienceKey, AudienceResults>
  /** Headlines more than 10% ahead of baseline / headlines with a baseline. */
  ahead: number
  measurable: number
  sources: MetricSource[]
  /** Plain-language lines for the "Not included" footer. */
  unavailable: string[]
}

/** Within ±10% counts as "about the same" (the arc's middle ring). */
export const AHEAD_THRESHOLD_PCT = 10
