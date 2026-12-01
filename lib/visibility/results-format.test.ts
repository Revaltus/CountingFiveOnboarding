import { describe, expect, it } from 'vitest'
import { arcLabel, baselineDelta, formatValue, priorDelta, standingOf } from './results-format'
import type { ResultMetric } from './results-types'

const m = (over: Partial<ResultMetric>): ResultMetric => ({
  id: 'x', label: 'X', format: 'count', value: 1240, prior: 1160, baselineAvg: 860, changePct: 44.2,
  series: [], source: 'Search Console', ...over,
})

describe('results-format', () => {
  it('formats values by kind', () => {
    expect(formatValue(m({}), 1240)).toBe('1,240')
    expect(formatValue(m({ format: 'percent' }), 2.06)).toBe('2.1%')
    expect(formatValue(m({ format: 'ratio', outOf: 10 }), 3)).toBe('3 of 10')
    expect(formatValue(m({}), null)).toBe('—')
  })
  it('baseline delta and no-baseline', () => {
    expect(baselineDelta(m({}))).toEqual({ text: '▲ 44% vs baseline', dir: 'up' })
    expect(baselineDelta(m({ changePct: null }))).toEqual({ text: 'no baseline', dir: 'none' })
  })
  it('prior delta: absolute for small counts, % for large, flipped for position', () => {
    expect(priorDelta(m({ value: 14, prior: 10 }), '2026-10')?.text).toBe('▲ 4 vs Oct')
    expect(priorDelta(m({}), '2026-10')?.text).toBe('▲ 7% vs Oct')
    expect(priorDelta(m({ format: 'position', lowerIsBetter: true, value: 14.1, prior: 15 }), '2026-10')).toEqual({ text: '▲ 0.9 vs Oct', dir: 'up' })
    expect(priorDelta(m({ prior: null }), '2026-10')).toBeNull()
    expect(priorDelta(m({ value: 5, prior: 5 }), '2026-10')?.dir).toBe('flat')
  })
  it('standing and arc labels', () => {
    expect(standingOf(44)).toBe('ahead')
    expect(standingOf(-4)).toBe('same')
    expect(standingOf(-30)).toBe('behind')
    expect(standingOf(null)).toBe('none')
    expect(arcLabel(m({}))).toBe('▲ 44%')
    expect(arcLabel(m({ changePct: null, value: 14 }))).toBe('14')
    expect(arcLabel(null)).toBe('—')
  })
})
