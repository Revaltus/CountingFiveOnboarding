import { describe, expect, it } from 'vitest'
import { renderVisibilityPdf } from './render'
import { evaluateRubric } from '@/lib/visibility/rubric'
import { fallbackNarrative } from '@/lib/visibility/narrative'
import { scoreAll } from '@/lib/visibility/score'
import { categoryScoresFixture, goodContext } from '@/lib/visibility/__fixtures__/rubric-fixtures'
import type { VisibilityResult } from '@/lib/visibility/types'
import { buildResultsLayer } from '@/lib/visibility/results'
import type { MonthlyRow } from '@/lib/site-data/types'
import type { SessionSchema } from '@/types/session-schema'

describe('renderVisibilityPdf', () => {
  it('renders a report to a real PDF buffer', async () => {
    const checks = evaluateRubric(goodContext())
    const scores = scoreAll(checks)
    const result: VisibilityResult = {
      rubricVersion: 'x',
      url: 'https://firm.com',
      domain: 'firm.com',
      isLiveDomain: true,
      auditedAt: '2026-11-10T12:00:00Z',
      pagesCrawled: 10,
      checks,
      ...scores,
      categoryScores: categoryScoresFixture(90),
      ranks: null,
      gbp: null,
      probe: null,
      unavailable: [],
    }
    const buf = await renderVisibilityPdf(result, fallbackNarrative(checks), 'Firm & Co. CPA')
    expect(buf.length).toBeGreaterThan(2000)
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-')

    // With a Results layer (arrows and ≤ must not reach the built-in fonts).
    const gscRow = (month: string, clicks: number): MonthlyRow => ({
      source: 'gsc',
      month,
      unavailable: [],
      data: {
        property: 'p',
        month,
        totals: { clicks, impressions: clicks * 30, ctr: 0.03, position: 12 },
        brand: null,
        queries: [{ query: 'firm cpa', clicks, impressions: 50, ctr: 0, position: 3 }],
        pages: [],
      },
    })
    const layer = buildResultsLayer({
      month: '2026-11',
      launchDate: '2026-08-01',
      rows: ['2026-01', '2026-02', '2026-03', '2026-04'].map((m) => gscRow(m, 100)).concat(gscRow('2026-10', 120), gscRow('2026-11', 150)),
      connected: ['gsc'],
      schema: {} as SessionSchema,
      brandTerms: [],
    })
    const withResults = await renderVisibilityPdf(result, fallbackNarrative(checks), 'Firm & Co. CPA', layer)
    expect(withResults.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(withResults.length).toBeGreaterThan(buf.length)
  }, 30_000)
})
