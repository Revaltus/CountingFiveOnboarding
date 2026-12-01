'use client'

import { useRef, useState } from 'react'
import { AUDIENCES } from '@/lib/visibility/audiences'
import type { AudienceKey, AudienceScores } from '@/lib/visibility/types'
import type { ResultsLayer } from '@/lib/visibility/results-types'
import { arcLabel, monthYear } from '@/lib/visibility/results-format'
import { AudienceArc, type ArcMode } from './AudienceArc'
import { AudienceBadge, AudienceScoreChip } from './AudienceBadge'
import { AUD_BG_TINT, AUD_BORDER, audienceSectionId } from './audience-styles'

interface Press {
  key: AudienceKey
  touch: boolean
  wasActive: boolean
}

const RING_KEY = [
  { label: 'Inner ring: below baseline', cls: 'opacity-40' },
  { label: 'Middle: about the same (±10%)', cls: 'opacity-70' },
  { label: 'Outer: ahead of baseline', cls: 'opacity-100' },
]

export function AudienceOverview({
  scores,
  overall,
  results = null,
}: {
  scores: AudienceScores
  overall: number | null
  results?: ResultsLayer | null
}) {
  const [mode, setMode] = useState<ArcMode>(results ? 'results' : 'score')
  const showResults = mode === 'results' && !!results
  const [active, setActive] = useState<AudienceKey | null>(null)
  const activeRef = useRef<AudienceKey | null>(null)
  const press = useRef<Press | null>(null)

  const activate = (key: AudienceKey | null) => {
    activeRef.current = key
    setActive(key)
  }

  // Recorded on pointerdown, before focus fires, so a first tap on a touch
  // screen only reveals "You are here"; a second tap opens the section.
  const onPress = (key: AudienceKey, pointerType: string) => {
    press.current = { key, touch: pointerType === 'touch', wasActive: activeRef.current === key }
  }

  const select = (key: AudienceKey) => {
    const p = press.current
    press.current = null
    if (p?.key === key && p.touch && !p.wasActive) {
      activate(key)
      return
    }
    const el = document.getElementById(audienceSectionId(key))
    if (!(el instanceof HTMLDetailsElement)) return
    el.open = true
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
  }

  const pill = (m: ArcMode, label: string) => (
    <button
      type="button"
      aria-pressed={mode === m}
      onClick={() => setMode(m)}
      className={`rounded-pill px-4 py-1.5 font-heading text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-cyan ${
        mode === m ? 'bg-brand-navy text-text-inverse' : 'text-text-secondary hover:text-brand-navy'
      }`}
    >
      {label}
    </button>
  )

  return (
    <div>
      {results && (
        <div className="mb-3 flex justify-center">
          <div role="group" aria-label="Arc view" className="inline-flex rounded-pill border border-border-strong bg-surface-subtle p-1">
            {pill('score', 'Site score')}
            {pill('results', 'Results vs baseline')}
          </div>
        </div>
      )}
      <figure>
        <AudienceArc
          mode={mode}
          results={results}
          scores={scores}
          overall={overall}
          active={active}
          onActivate={activate}
          onPress={onPress}
          onSelect={select}
          className="w-full"
        />
        <figcaption className="mt-2 text-center text-xs font-body italic text-text-secondary">
          {showResults
            ? `Where each audience's headline result landed in ${monthYear(results!.month)}, compared with the old site's monthly average. A hollow dot has no baseline yet.`
            : 'Focused visibility across all five channels'}
        </figcaption>
        {showResults && (
          <ul className="mt-2 flex flex-wrap justify-center gap-x-5 gap-y-1 text-xs font-body text-text-secondary">
            {RING_KEY.map((r) => (
              <li key={r.label} className="flex items-center gap-1.5">
                <span aria-hidden="true" className={`h-2.5 w-5 rounded-sm bg-aud-niche ${r.cls}`} />
                {r.label}
              </li>
            ))}
          </ul>
        )}
      </figure>
      <ul className="mt-6 grid gap-2 sm:grid-cols-2">
        {AUDIENCES.map((a) => {
          const isActive = active === a.key
          const dimmed = active !== null && !isActive
          return (
            <li key={a.key}>
              <button
                type="button"
                aria-label={`${a.n}. ${a.label}: ${showResults ? arcLabel(results!.audiences[a.key]?.headline ?? null) : scores[a.key]?.score ?? 'not measured'}. Show details`}
                onPointerEnter={(e) => e.pointerType !== 'touch' && activate(a.key)}
                onPointerLeave={(e) => e.pointerType !== 'touch' && activate(null)}
                onPointerDown={(e) => onPress(a.key, e.pointerType)}
                onFocus={() => activate(a.key)}
                onBlur={() => activate(null)}
                onClick={() => select(a.key)}
                className={`flex w-full items-center gap-3 rounded-lg border-2 px-3 py-2 text-left text-sm font-body transition-[background-color,border-color,opacity] duration-200 motion-reduce:transition-none focus-visible:outline-none ${
                  isActive ? `${AUD_BG_TINT[a.key]} ${AUD_BORDER[a.key]}` : 'border-transparent'
                } ${dimmed ? 'opacity-60' : 'opacity-100'}`}
              >
                <AudienceBadge audience={a.key} size="sm" />
                <span className="min-w-0 flex-1 text-text-primary">
                  <span className="font-heading font-semibold">{a.label}</span>{' '}
                  <span className="text-text-secondary">— {a.summary}</span>
                </span>
                <AudienceScoreChip
                  audience={a.key}
                  score={scores[a.key]?.score ?? null}
                  text={showResults ? arcLabel(results!.audiences[a.key]?.headline ?? null) : undefined}
                />
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
