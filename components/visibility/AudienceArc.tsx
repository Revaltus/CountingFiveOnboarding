import type { KeyboardEvent, PointerEvent } from 'react'
import { AUDIENCES } from '@/lib/visibility/audiences'
import type { AudienceKey, AudienceScores } from '@/lib/visibility/types'
import type { ResultMetric, ResultsLayer } from '@/lib/visibility/results-types'
import { arcLabel, standingOf, STANDING_LABEL } from '@/lib/visibility/results-format'
import { ARC_STOP_END, ARC_STOP_START, AUD_FILL, AUD_RING_STOP, AUD_STROKE } from './audience-styles'
import { bandRadius, changeRingT, scoreDotRadius } from '@/lib/visibility/arc-geometry'

// The Revaltus brochure's half-circle: bands left → right are 4, 3, 1, 2, 5,
// each in three gradient tones (outer base, mid, inner light) around a navy
// "your firm" core, with a ringed marker outside each band.
//
// Score mode: each numbered white dot rests at its band's inner edge; the
// active audience's dot travels out to its score with a "You are here" pill.
// Results mode: the rings mean below / about the same / ahead of the
// pre-launch baseline, a dashed line marks the baseline, every dot sits where
// its headline result landed (hollow = no baseline), and the labels show the
// change.
const ARC_ORDER: AudienceKey[] = ['search', 'talent', 'prospects', 'niche', 'ai']

const VB_W = 500
const PAD_X = 34
const PAD_TOP = 14
const CX = 250
const CY = 250
const R_CORE = 92
const R_OUTER = 196
const R_BAND_IN = R_CORE + 8
const RING_W = (R_OUTER - R_BAND_IN) / 3
const GAP_DEG = 1.2
const DOT_R = 13
const R_MARKER = R_OUTER + 20
const R_LABEL = R_OUTER + 44
const PILL_W = 72
const PILL_H = 18

// Short names for the outside labels (the cards carry the full labels).
const ARC_METRIC: Record<string, string> = {
  inquiries: 'inquiries',
  niche_clicks: 'industry-search clicks',
  talent_views: 'careers & team views',
  gsc_clicks: 'Google clicks',
  ai_sessions: 'AI assistant visits',
}

const polar = (r: number, deg: number) => {
  const rad = (deg * Math.PI) / 180
  return { x: CX + r * Math.cos(rad), y: CY - r * Math.sin(rad) }
}

function wedge(rIn: number, rOut: number, startDeg: number, endDeg: number): string {
  const a = polar(rOut, startDeg)
  const b = polar(rOut, endDeg)
  const c = polar(rIn, endDeg)
  const d = polar(rIn, startDeg)
  return `M ${a.x} ${a.y} A ${rOut} ${rOut} 0 0 1 ${b.x} ${b.y} L ${c.x} ${c.y} A ${rIn} ${rIn} 0 0 0 ${d.x} ${d.y} Z`
}

// Centre of the "You are here" pill, kept inside the viewBox. On the
// near-horizontal side bands it sits just above the dot (along the radius it
// would land on the navy core); elsewhere it sits beside the dot along its
// radius — outward in the band's inner half, inward in the outer half.
function pillCentre(r: number, deg: number) {
  const rad = (deg * Math.PI) / 180
  const ux = Math.abs(Math.cos(rad))
  const uy = Math.abs(Math.sin(rad))
  const dot = polar(r, deg)
  const clearance = DOT_R + 4 + (ux * PILL_W) / 2 + (uy * PILL_H) / 2
  const outward = r < (R_BAND_IN + R_OUTER) / 2
  const p = ux > 0.7 ? { x: dot.x, y: dot.y - DOT_R - 4 - PILL_H / 2 } : polar(outward ? r + clearance : r - clearance, deg)
  return {
    x: Math.min(VB_W - PILL_W / 2 - 2, Math.max(PILL_W / 2 + 2, p.x)),
    y: Math.max(PILL_H / 2 + 2, p.y),
  }
}

const gradId = (key: AudienceKey, ring: number) => `aud-arc-${key}-${ring}`

export type ArcMode = 'score' | 'results'

export interface AudienceArcProps {
  scores: AudienceScores
  overall: number | null
  mode?: ArcMode
  results?: ResultsLayer | null
  className?: string
  active?: AudienceKey | null
  onActivate?: (key: AudienceKey | null) => void
  onPress?: (key: AudienceKey, pointerType: string) => void
  onSelect?: (key: AudienceKey) => void
}

function resultTitle(label: string, n: number | undefined, h: ResultMetric | null): string {
  if (!h) return `${n}. ${label}: not measured`
  return `${n}. ${label}: ${arcLabel(h)} ${ARC_METRIC[h.id] ?? h.label} (${STANDING_LABEL[standingOf(h.changePct)].toLowerCase()})`
}

export function AudienceArc({ scores, overall, mode = 'score', results = null, className = '', active = null, onActivate, onPress, onSelect }: AudienceArcProps) {
  const span = 180 / ARC_ORDER.length
  const interactive = Boolean(onSelect)
  const showResults = mode === 'results' && !!results
  const restR = scoreDotRadius(0, R_BAND_IN, R_OUTER, DOT_R)
  const bands = ARC_ORDER.map((key, i) => {
    const start = 180 - i * span - GAP_DEG / 2
    const end = 180 - (i + 1) * span + GAP_DEG / 2
    const midDeg = (start + end) / 2
    const meta = AUDIENCES.find((a) => a.key === key)
    const score = scores[key]?.score ?? null
    const scoreR = scoreDotRadius(score, R_BAND_IN, R_OUTER, DOT_R)
    const headline = results?.audiences[key]?.headline ?? null
    const resultR = bandRadius(changeRingT(headline?.changePct ?? null), R_BAND_IN, R_OUTER, DOT_R)
    return {
      key, start, end, midDeg, meta, score, scoreR, headline,
      rest: polar(restR, midDeg), at: polar(scoreR, midDeg), resultAt: polar(resultR, midDeg),
    }
  })
  const baseR = bandRadius(changeRingT(0), R_BAND_IN, R_OUTER, DOT_R)
  const b0 = polar(baseR, 180)
  const b1 = polar(baseR, 0)

  const onKey = (key: AudienceKey) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelect?.(key)
    }
  }
  const notTouch = (e: PointerEvent) => e.pointerType !== 'touch'

  return (
    <svg
      viewBox={`${-PAD_X} ${-PAD_TOP} ${VB_W + PAD_X * 2} ${268 + PAD_TOP}`}
      role={interactive ? 'group' : 'img'}
      aria-label={showResults ? 'Results vs the pre-launch baseline by audience' : 'Visibility score by audience'}
      className={className}
    >
      <defs>
        {ARC_ORDER.flatMap((key) =>
          AUD_RING_STOP[key].map((tone, ring) => (
            <linearGradient key={gradId(key, ring)} id={gradId(key, ring)} x1="0" y1="0" x2="1" y2="0" className={tone}>
              <stop offset="0" className={ARC_STOP_START} />
              <stop offset="1" className={ARC_STOP_END} />
            </linearGradient>
          )),
        )}
      </defs>
      {bands.map(({ key, start, end, midDeg, meta, score, headline, rest, at, resultAt }) => {
        const isActive = active === key
        const dimmed = active !== null && !isActive
        const marker = polar(R_MARKER, midDeg)
        const label = polar(R_LABEL, midDeg)
        const target = showResults ? resultAt : isActive ? at : rest
        const hollow = showResults && headline?.changePct == null
        const title = showResults ? resultTitle(meta?.label ?? key, meta?.n, headline) : `${meta?.n}. ${meta?.label}: ${score ?? 'not measured'}`
        return (
          <g
            key={key}
            role={interactive ? 'button' : undefined}
            tabIndex={interactive ? 0 : undefined}
            aria-label={interactive ? `${title}. Show details` : undefined}
            className={interactive ? 'cursor-pointer outline-none [&:focus-visible>g>path:first-child]:stroke-brand-navy [&:focus-visible>g>path:first-child]:stroke-2' : undefined}
            onPointerEnter={(e) => notTouch(e) && onActivate?.(key)}
            onPointerLeave={(e) => notTouch(e) && onActivate?.(null)}
            onPointerDown={(e) => onPress?.(key, e.pointerType)}
            onFocus={() => onActivate?.(key)}
            onBlur={() => onActivate?.(null)}
            onClick={() => onSelect?.(key)}
            onKeyDown={interactive ? onKey(key) : undefined}
          >
            <title>{title}</title>
            <g className={`transition-opacity duration-300 motion-reduce:transition-none ${dimmed ? 'opacity-45' : 'opacity-100'}`}>
              {[0, 1, 2].map((ring) => {
                const rOut = R_OUTER - ring * RING_W
                return <path key={ring} d={wedge(rOut - RING_W, rOut, start, end)} fill={`url(#${gradId(key, ring)})`} />
              })}
            </g>
            <g
              opacity={!showResults && score === null ? 0.6 : 1}
              className="transition-transform duration-500 ease-out motion-reduce:transition-none"
              style={{ transform: `translate(${target.x - rest.x}px, ${target.y - rest.y}px)` }}
            >
              <circle
                cx={rest.x}
                cy={rest.y}
                r={DOT_R}
                strokeWidth={hollow ? 2 : 0}
                strokeDasharray={hollow ? '3 2.5' : undefined}
                className={hollow ? `fill-surface-card ${AUD_STROKE[key]}` : 'fill-surface-card'}
              />
              <text x={rest.x} y={rest.y + 4.5} textAnchor="middle" className="pointer-events-none fill-brand-navy font-heading text-[13px] font-bold">
                {meta?.n}
              </text>
            </g>
            <circle cx={marker.x} cy={marker.y} r={7} strokeWidth={2.5} className={`fill-surface-card ${AUD_STROKE[key]}`} />
            <circle cx={marker.x} cy={marker.y} r={3} className={AUD_FILL[key]} />
            {showResults ? (
              <>
                <text x={label.x} y={label.y + 1} textAnchor="middle" className="pointer-events-none fill-brand-navy font-heading text-[15px] font-bold">
                  {arcLabel(headline)}
                </text>
                <text x={label.x} y={label.y + 14} textAnchor="middle" className="pointer-events-none fill-text-secondary font-body text-[9px]">
                  {headline ? ARC_METRIC[headline.id] ?? headline.label : 'not connected'}
                </text>
              </>
            ) : (
              <text x={label.x} y={label.y + 5} textAnchor="middle" className="pointer-events-none fill-brand-navy font-heading text-[15px] font-bold">
                {score ?? '—'}
              </text>
            )}
          </g>
        )
      })}
      <g aria-hidden="true" className={`pointer-events-none transition-opacity duration-300 motion-reduce:transition-none ${showResults ? 'opacity-100' : 'opacity-0'}`}>
        <path d={`M ${b0.x} ${b0.y} A ${baseR} ${baseR} 0 0 1 ${b1.x} ${b1.y}`} strokeWidth={1.2} strokeDasharray="3 4" className="fill-none stroke-brand-navy opacity-60" />
        <text x={b1.x + 4} y={CY + 11} className="fill-text-secondary font-heading text-[8px] font-semibold tracking-wide">BASELINE</text>
      </g>
      <path d={`M ${CX - R_CORE + 6} ${CY} A ${R_CORE - 6} ${R_CORE - 6} 0 0 1 ${CX + R_CORE - 6} ${CY} Z`} className="fill-aud-core" />
      {showResults ? (
        <>
          <text x={CX} y={CY - 30} textAnchor="middle" className="fill-text-inverse font-heading text-[30px] font-bold">
            {results!.measurable ? `${results!.ahead} of ${results!.measurable}` : '—'}
          </text>
          <text x={CX} y={CY - 12} textAnchor="middle" className="fill-text-inverse font-body text-[10px]">
            {results!.measurable ? 'audiences ahead of baseline' : 'no baseline yet'}
          </text>
        </>
      ) : (
        <>
          <text x={CX} y={CY - 30} textAnchor="middle" className="fill-text-inverse font-heading text-[38px] font-bold">
            {overall ?? '—'}
          </text>
          <text x={CX} y={CY - 12} textAnchor="middle" className="fill-text-inverse font-body text-[10px]">
            overall visibility
          </text>
        </>
      )}
      {interactive &&
        !showResults &&
        bands.map(({ key, midDeg, scoreR }) => {
          const p = pillCentre(scoreR, midDeg)
          const isActive = active === key
          return (
            <g
              key={`pill-${key}`}
              aria-hidden="true"
              className={`pointer-events-none transition-opacity motion-reduce:transition-none ${isActive ? 'opacity-100 delay-300 duration-300' : 'opacity-0 duration-150'}`}
            >
              <rect x={p.x - PILL_W / 2} y={p.y - PILL_H / 2} width={PILL_W} height={PILL_H} rx={PILL_H / 2} className="fill-aud-core" />
              <text x={p.x} y={p.y + 3.5} textAnchor="middle" className="fill-text-inverse font-heading text-[10px] font-semibold">
                You are here
              </text>
            </g>
          )
        })}
    </svg>
  )
}
