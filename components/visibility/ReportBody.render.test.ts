import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReportBody } from './ReportBody'
import { evaluateRubric } from '@/lib/visibility/rubric'
import { fallbackNarrative } from '@/lib/visibility/narrative'
import { scoreAll } from '@/lib/visibility/score'
import { buildResultsLayer } from '@/lib/visibility/results'
import { categoryScoresFixture, goodContext } from '@/lib/visibility/__fixtures__/rubric-fixtures'
import type { MonthlyRow } from '@/lib/site-data/types'
import type { VisibilityResult } from '@/lib/visibility/types'
import type { SessionSchema } from '@/types/session-schema'

const checks = evaluateRubric(goodContext())
const result: VisibilityResult = {
  rubricVersion: 'x', url: 'https://firm.com', domain: 'firm.com', isLiveDomain: true, auditedAt: '2026-11-10T12:00:00Z',
  pagesCrawled: 10, checks, ...scoreAll(checks), categoryScores: categoryScoresFixture(90), ranks: null, gbp: null, probe: null, unavailable: [],
}
const gscRow = (month: string, clicks: number): MonthlyRow => ({
  source: 'gsc', month, unavailable: [],
  data: { property: 'p', month, totals: { clicks, impressions: clicks * 30, ctr: 0.03, position: 12 }, brand: null, queries: [], pages: [] },
})
const layer = buildResultsLayer({
  month: '2026-11', launchDate: '2026-08-01',
  rows: ['2026-01', '2026-02', '2026-03'].map((m) => gscRow(m, 100)).concat(gscRow('2026-10', 120), gscRow('2026-11', 150)),
  connected: ['gsc', 'ga4'], schema: {} as SessionSchema, brandTerms: [],
})

describe('ReportBody with a Results layer', () => {
  it('renders the results arc, cards, progress table and footer', () => {
    const html = renderToStaticMarkup(createElement(ReportBody, { result, narrative: fallbackNarrative(checks), trend: [], results: layer }))
    expect(html).toContain('Results vs baseline')
    expect(html).toContain('1 of 1')
    expect(html).toContain('Results · November')
    expect(html).toContain('▲ 50% vs baseline')
    expect(html).toContain('Results over time')
    expect(html).toContain("Google Analytics for November hasn&#x27;t been captured yet")
  })
  it('site-only reports render as before', () => {
    const html = renderToStaticMarkup(createElement(ReportBody, { result, narrative: fallbackNarrative(checks), trend: [] }))
    expect(html).not.toContain('Results vs baseline')
    expect(html).toContain('overall visibility')
  })
})
