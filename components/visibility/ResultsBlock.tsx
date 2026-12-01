import { bandRadius, changeRingT } from '@/lib/visibility/arc-geometry'
import type { AudienceResults, ResultMetric } from '@/lib/visibility/results-types'
import {
  baselineDelta,
  formatValue,
  monthLabel,
  priorDelta,
  standingOf,
  STANDING_LABEL,
  type Direction,
} from '@/lib/visibility/results-format'
import type { AudienceKey } from '@/lib/visibility/types'
import { AUD_BG, AUD_FILL, AUD_RING_FILL, AUD_STROKE } from './audience-styles'

const DIR_CLS: Record<Direction, string> = {
  up: 'text-success',
  down: 'text-error',
  flat: 'text-text-secondary',
  none: 'text-text-secondary',
}

function shiftMonth(month: string, n: number): string {
  const d = new Date(`${month}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 7)
}

// One audience's band of the arc, small: three rings, the dashed baseline,
// and the dot where this month's headline landed (hollow = no baseline).
export function MiniWedge({ audience, changePct }: { audience: AudienceKey; changePct: number | null }) {
  const cx = 46
  const cy = 58
  const rIn = 14
  const rOut = 54
  const ring = (rOut - rIn) / 3
  const s = 116
  const e = 64
  const pt = (r: number, deg: number) => ({ x: cx + r * Math.cos((deg * Math.PI) / 180), y: cy - r * Math.sin((deg * Math.PI) / 180) })
  const wedge = (ri: number, ro: number) => {
    const a = pt(ro, s)
    const b = pt(ro, e)
    const c = pt(ri, e)
    const d = pt(ri, s)
    return `M ${a.x} ${a.y} A ${ro} ${ro} 0 0 1 ${b.x} ${b.y} L ${c.x} ${c.y} A ${ri} ${ri} 0 0 0 ${d.x} ${d.y} Z`
  }
  const rb = bandRadius(changeRingT(0), rIn, rOut, 5)
  const b0 = pt(rb, s)
  const b1 = pt(rb, e)
  const dot = pt(bandRadius(changeRingT(changePct), rIn, rOut, 5), 90)
  const hollow = changePct == null
  return (
    <svg viewBox="0 0 92 60" className="h-[54px] w-[84px] shrink-0 overflow-visible" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <path key={i} d={wedge(rOut - (i + 1) * ring, rOut - i * ring)} className={AUD_RING_FILL[audience][i]} />
      ))}
      <path d={`M ${b0.x} ${b0.y} A ${rb} ${rb} 0 0 1 ${b1.x} ${b1.y}`} strokeWidth={1.2} strokeDasharray="2 3" className="fill-none stroke-brand-navy opacity-70" />
      <circle
        cx={dot.x}
        cy={dot.y}
        r={5}
        strokeWidth={hollow ? 1.6 : 0.8}
        strokeDasharray={hollow ? '2 1.6' : undefined}
        className={hollow ? `fill-surface-card ${AUD_STROKE[audience]}` : 'fill-surface-card stroke-brand-navy'}
      />
    </svg>
  )
}

// Monthly series with the baseline average as a dashed line.
export function Sparkline({ audience, metric }: { audience: AudienceKey; metric: ResultMetric }) {
  const pts = metric.series.filter((p): p is { month: string; value: number } => p.value != null)
  if (pts.length < 2 && metric.baselineAvg == null) return null
  const W = 120
  const H = 34
  const pad = 4
  const values = [...pts.map((p) => p.value), ...(metric.baselineAvg != null ? [metric.baselineAvg] : [])]
  const max = Math.max(...values)
  const min = Math.min(...values)
  const range = max - min || 1
  const y = (v: number) => {
    const t = (v - min) / range
    return H - pad - (metric.lowerIsBetter ? 1 - t : t) * (H - pad * 2)
  }
  const x = (i: number) => (pts.length < 2 ? W : (i / (pts.length - 1)) * W)
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mt-1 block h-[34px] w-full" aria-hidden="true">
      {pts.length >= 2 && <polygon points={`0,${H} ${line} ${W},${H}`} className={`${AUD_FILL[audience]} opacity-20`} />}
      {metric.baselineAvg != null && (
        <line x1={0} x2={W} y1={y(metric.baselineAvg)} y2={y(metric.baselineAvg)} strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" className={AUD_STROKE[audience]} />
      )}
      {pts.length >= 2 && (
        <polyline points={line} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" className={AUD_STROKE[audience]} />
      )}
    </svg>
  )
}

function MetricCard({ audience, metric, month }: { audience: AudienceKey; metric: ResultMetric; month: string }) {
  const prior = priorDelta(metric, shiftMonth(month, -1))
  const base = baselineDelta(metric)
  return (
    <div className="grid min-w-0 content-start gap-1 rounded-lg border border-border-default bg-surface-card px-3.5 py-3">
      <span className="text-xs font-body text-text-secondary">{metric.label}</span>
      <span className="font-heading text-2xl font-bold leading-tight text-brand-navy tabular-nums">{formatValue(metric, metric.value)}</span>
      <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 font-heading text-xs font-semibold">
        {prior && <span className={DIR_CLS[prior.dir]}>{prior.text}</span>}
        {metric.format !== 'ratio' && <span className={DIR_CLS[base.dir]}>{base.text}</span>}
      </span>
      <Sparkline audience={audience} metric={metric} />
      <span className="text-[11px] font-body text-text-muted">
        {metric.detail ? `${metric.detail} · ` : ''}
        {metric.source}
      </span>
    </div>
  )
}

export function ResultsBlock({ audience, results, month }: { audience: AudienceKey; results: AudienceResults; month: string }) {
  if (!results.metrics.length) return null
  const change = results.headline?.changePct ?? null
  return (
    <div className="grid gap-3 px-6 pb-1 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="flex items-center gap-2 text-xs font-heading font-semibold uppercase tracking-wide text-brand-navy">
          <span aria-hidden="true" className={`h-1 w-5 rounded-full ${AUD_BG[audience]}`} />
          Results · {monthLabel(month)}
        </h3>
        <span className="ml-auto flex items-center gap-2 text-xs font-body text-text-secondary">
          {results.headline ? STANDING_LABEL[standingOf(change)] : null}
          {results.headline && <MiniWedge audience={audience} changePct={change} />}
        </span>
      </div>
      <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(180px,1fr))]">
        {results.metrics.map((m) => (
          <MetricCard key={m.id} audience={audience} metric={m} month={month} />
        ))}
      </div>
      {results.note && <p className="border-l-[3px] border-border-strong pl-2.5 text-xs font-body text-text-secondary">{results.note}</p>}
    </div>
  )
}
