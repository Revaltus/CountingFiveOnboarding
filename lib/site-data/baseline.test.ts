import { describe, expect, it, vi } from 'vitest'
import {
  CAPS,
  brandTerms,
  buildBingBaseline,
  buildGa4Baseline,
  buildGscBaseline,
  ga4Window,
  groupPageQueries,
  gscWindow,
  monthSlices,
} from './baseline'
import type { GscQueryRequest, GscRow } from './gsc'
import type { Ga4ReportRequest, Ga4Row } from './ga4'
import { pendingSources } from './run-baseline'
import { summarizeBaseline } from './summary'
import type { ConnectionRow } from './store'

const NOW = new Date('2026-11-30T12:00:00Z')
const row = (keys: string[], clicks: number, impressions = clicks * 10): GscRow => ({ keys, clicks, impressions, ctr: 0.1, position: 4.26 })

describe('windows', () => {
  it('GSC: 16 months ending 3 days ago; GA4: 13 months ending yesterday', () => {
    expect(gscWindow(NOW)).toEqual({ start: '2025-07-28', end: '2026-11-27' })
    expect(ga4Window(NOW)).toEqual({ start: '2025-10-30', end: '2026-11-29' })
  })
  it('slices calendar months clipped to the window', () => {
    expect(monthSlices({ start: '2026-01-15', end: '2026-03-10' })).toEqual([
      { month: '2026-01', start: '2026-01-15', end: '2026-01-31' },
      { month: '2026-02', start: '2026-02-01', end: '2026-02-28' },
      { month: '2026-03', start: '2026-03-01', end: '2026-03-10' },
    ])
  })
})

describe('brandTerms', () => {
  it('keeps distinctive words and the domain stem', () => {
    expect(brandTerms('Abramson Company LLC', ['abramsoncpa.com'])).toEqual(['abramson', 'abramsoncpa'])
    expect(brandTerms('The Tax & Accounting Group', ['ttag.com'])).toEqual(['ttag'])
    expect(brandTerms(null, [])).toEqual([])
  })
})

describe('groupPageQueries', () => {
  it('ranks pages by clicks and keeps the top queries per page', () => {
    const rows = [
      row(['/a', 'q1'], 1),
      row(['/b', 'q1'], 50),
      ...Array.from({ length: 8 }, (_, i) => row(['/a', `qa${i}`], 10 + i)),
    ]
    const out = groupPageQueries(rows)
    expect(out.map((p) => p.page)).toEqual(['/a', '/b'])
    expect(out[0].queries).toHaveLength(CAPS.queriesPerPage)
    expect(out[0].queries[0]).toMatchObject({ query: 'qa7', clicks: 17, position: 4.3 })
  })
})

describe('buildGscBaseline', () => {
  it('builds every section, records a failed one, and never estimates gen-AI data', async () => {
    const calls: GscQueryRequest[] = []
    const query = vi.fn(async (req: GscQueryRequest & { startRow?: number }) => {
      calls.push(req)
      const d = req.dimensions.join(',')
      if (d === 'date') return [row(['2026-11-01'], 5), row(['2026-11-02'], 7)]
      if (d === 'page') return [row(['https://firm.com/tax'], 3)]
      if (d === 'query') throw new Error('Google API 500: backend error')
      if (d === 'page,query') return [row(['https://firm.com/tax', 'tax help'], 3)]
      if (req.dimensionFilterGroups) return [row([], 4, 40)]
      return [row([], 12, 120)]
    })
    const snap = await buildGscBaseline({ property: 'sc-domain:firm.com', query, now: NOW, firmName: 'Firm CPA', apexes: ['firm.com'] })
    expect(snap.data.daily).toHaveLength(2)
    expect(snap.data.months.length).toBeGreaterThanOrEqual(16)
    expect(snap.data.topQueries).toEqual([])
    expect(snap.data.totals).toEqual({ clicks: 12, impressions: 120 })
    expect(snap.data.brand).toMatchObject({ terms: ['firm'], clicks: 4, otherClicks: 8 })
    expect(snap.unavailable.map((u) => u.section)).toEqual(['top_queries', 'genai_impressions'])
    expect(snap.unavailable[0].reason).toMatch(/backend error/)
    const brandCall = calls.find((c) => c.dimensionFilterGroups)
    expect(brandCall?.dimensionFilterGroups?.[0].filters[0]).toEqual({ dimension: 'query', operator: 'includingRegex', expression: 'firm' })
  })
})

describe('buildGa4Baseline', () => {
  it('maps reports and filters AI sources by source only', async () => {
    const reqs: Ga4ReportRequest[] = []
    const r = (dims: string[], mets: number[]): Ga4Row => ({
      dimensionValues: dims.map((value) => ({ value })),
      metricValues: mets.map((m) => ({ value: String(m) })),
    })
    const report = vi.fn(async (req: Ga4ReportRequest) => {
      reqs.push(req)
      const d = req.dimensions.map((x) => x.name).join(',')
      if (d === 'yearMonth') return [r(['202611'], [40, 100, 60, 5])]
      if (d === 'landingPage') return [r(['/tax'], [10, 6, 1, 300])]
      if (d === 'yearMonth,sessionSource') return [r(['202611', 'chatgpt.com'], [9, 8, 3])]
      return []
    })
    const snap = await buildGa4Baseline({ propertyId: '123', report, now: NOW })
    expect(snap.data.monthly).toEqual([{ month: '2026-11', users: 40, sessions: 100, engagedSessions: 60, keyEvents: 5 }])
    expect(snap.data.landingPages[0]).toEqual({ page: '/tax', sessions: 10, engagedSessions: 6, keyEvents: 1, avgEngagementSeconds: 30 })
    expect(snap.data.ai.byMonth).toEqual([{ month: '2026-11', source: 'chatgpt.com', sessions: 9, engagedSessions: 8, keyEvents: 3 }])
    const aiReq = reqs.find((q) => q.dimensions.some((d) => d.name === 'sessionSource'))
    expect(JSON.stringify(aiReq?.dimensionFilter)).toMatch(/"fieldName":"sessionSource".*PARTIAL_REGEXP.*chatgpt/)
    expect(snap.unavailable).toEqual([])
  })
})

describe('buildBingBaseline', () => {
  it('aggregates weekly query rows and records AI citations as not in the API', async () => {
    const call = vi.fn(async (method: string) => {
      if (method === 'GetRankAndTrafficStats') {
        return [
          { Date: '/Date(1764460800000)/', Clicks: 2, Impressions: 20 },
          { Date: '/Date(1764374400000)/', Clicks: 1, Impressions: 10 },
        ]
      }
      if (method === 'GetQueryStats') {
        return [
          { Query: 'cpa near me', Clicks: 2, Impressions: 10, AvgImpressionPosition: 4 },
          { Query: 'cpa near me', Clicks: 1, Impressions: 30, AvgImpressionPosition: 8 },
        ]
      }
      return []
    }) as unknown as Parameters<typeof buildBingBaseline>[0]['call']
    const snap = await buildBingBaseline({ siteUrl: 'https://firm.com/', call })
    expect(snap.data.daily.map((d) => d.date)).toEqual(['2025-11-29', '2025-11-30'])
    expect(snap.data.totals).toEqual({ clicks: 3, impressions: 30 })
    expect(snap.data.queries).toEqual([{ query: 'cpa near me', clicks: 3, impressions: 40, avgPosition: 7 }])
    expect(snap.unavailable.map((u) => u.section)).toEqual(['ai_citations'])
  })
})

describe('pendingSources', () => {
  const base = {
    gsc_status: 'ok', gsc_property: 'sc-domain:firm.com',
    ga4_status: 'no_access', ga4_property_id: null,
    bing_status: 'ok', bing_site_url: 'https://firm.com/',
  } as unknown as ConnectionRow
  it('only connected sources without a baseline', () => {
    expect(pendingSources(base, [])).toEqual(['gsc', 'bing'])
    expect(pendingSources(base, ['gsc'])).toEqual(['bing'])
  })
})

describe('summarizeBaseline', () => {
  it('summarizes GSC headline numbers over the last 12 months', () => {
    const s = summarizeBaseline({
      source: 'gsc',
      created_at: '2026-11-30T00:00:00Z',
      period_start: '2025-07-28',
      period_end: '2026-11-27',
      unavailable: [{ section: 'genai_impressions', reason: 'Not in API' }],
      data: {
        totals: { clicks: 1500, impressions: 30000 },
        daily: [
          { date: '2025-08-01', clicks: 500, impressions: 1000 },
          { date: '2026-11-01', clicks: 1000, impressions: 29000 },
        ],
        months: [{ month: '2026-11', pages: [{ page: 'https://firm.com/tax', clicks: 9 }] }],
        brand: null,
      },
    })
    expect(s.headline[0]).toEqual({ label: 'Search clicks (12 mo)', value: '1,000' })
    expect(s.topPages).toEqual([{ page: '/tax', value: '9 clicks' }])
    expect(s.unavailable).toHaveLength(1)
  })
})
