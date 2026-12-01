import { describe, expect, it } from 'vitest'
import {
  buildBingMonth,
  buildGa4Month,
  buildGscMonth,
  ga4EarliestMonth,
  gscEarliestMonth,
  lastCompleteMonth,
  missingMonths,
  monthSpan,
  wantedMonths,
} from './monthly'
import { bingEarliestMonth, planMonthlyTasks } from './run-monthly'
import type { GscQueryRequest, GscRow } from './gsc'
import type { Ga4ReportRequest, Ga4Row } from './ga4'
import { inquiriesOf } from './types'

const g = (keys: string[], clicks: number, impressions = clicks * 10, position = 5): GscRow => ({ keys, clicks, impressions, ctr: 0.1, position })
const r = (dims: string[], mets: number[]): Ga4Row => ({
  dimensionValues: dims.map((value) => ({ value })),
  metricValues: mets.map((m) => ({ value: String(m) })),
})

describe('month windows', () => {
  it('a month is complete from the 4th of the next month', () => {
    expect(lastCompleteMonth(new Date('2026-12-03T23:00:00Z'))).toBe('2026-10')
    expect(lastCompleteMonth(new Date('2026-12-04T00:00:00Z'))).toBe('2026-11')
  })
  it('monthSpan covers the whole calendar month', () => {
    expect(monthSpan('2026-02')).toEqual({ month: '2026-02', start: '2026-02-01', end: '2026-02-28' })
  })
  it('with a launch date: 12 months before launch through the last complete month', () => {
    const w = wantedMonths({ now: new Date('2026-12-10T00:00:00Z'), launchDate: '2026-08-18', earliest: null })
    expect(w[0]).toBe('2025-08')
    expect(w[w.length - 1]).toBe('2026-11')
    expect(w).toHaveLength(16)
  })
  it('without a launch date: the last 13 complete months', () => {
    const w = wantedMonths({ now: new Date('2026-12-10T00:00:00Z'), launchDate: null, earliest: null })
    expect(w[0]).toBe('2025-11')
    expect(w).toHaveLength(13)
  })
  it('clips to the source earliest month and GSC retention', () => {
    const now = new Date('2026-12-10T00:00:00Z')
    expect(gscEarliestMonth(now)).toBe('2025-09')
    expect(wantedMonths({ now, launchDate: '2026-08-18', earliest: gscEarliestMonth(now) })[0]).toBe('2025-09')
    expect(ga4EarliestMonth('2026-03-15T10:00:00Z')).toBe('2026-04')
    expect(ga4EarliestMonth(null)).toBeNull()
  })
  it('missingMonths skips stored months', () => {
    expect(missingMonths(['2026-01', '2026-02'], new Set(['gsc:2026-01', 'ga4:2026-02']), 'gsc')).toEqual(['2026-02'])
  })
})

describe('planMonthlyTasks', () => {
  const base = {
    gsc_status: 'ok', gsc_property: 'sc-domain:x.com', ga4_status: 'ok', ga4_property_id: '1',
    bing_status: 'unchecked', bing_site_url: null, launch_date: '2026-10-01',
  }
  it('orders oldest month first across sources and skips GA4 when its lookup failed', () => {
    const now = new Date('2026-11-10T00:00:00Z')
    const tasks = planMonthlyTasks({ row: base, now, have: new Set(), ga4Earliest: '2026-09', bingDaily: undefined })
    expect(tasks[0]).toEqual({ source: 'gsc', month: '2025-10' })
    expect(tasks.filter((t) => t.source === 'ga4').map((t) => t.month)).toEqual(['2026-09', '2026-10'])
    expect(planMonthlyTasks({ row: base, now, have: new Set(), ga4Earliest: undefined, bingDaily: undefined }).some((t) => t.source === 'ga4')).toBe(false)
  })
  it('Bing only covers months wholly inside its daily window', () => {
    expect(bingEarliestMonth([{ date: '2026-06-14', clicks: 1, impressions: 1 }])).toBe('2026-07')
    expect(bingEarliestMonth([{ date: '2026-06-01', clicks: 1, impressions: 1 }])).toBe('2026-06')
    expect(bingEarliestMonth([])).toBeNull()
  })
})

describe('buildGscMonth', () => {
  it('pulls totals, brand split, queries and pages; brand failure is recorded, not fatal', async () => {
    const calls: GscQueryRequest[] = []
    const query = async (req: GscQueryRequest) => {
      calls.push(req)
      if (req.dimensionFilterGroups) throw new Error('boom')
      if (!req.dimensions.length) return [g([], 120, 3000, 14.2)]
      if (req.dimensions[0] === 'query') return [g(['dental cpa'], 10)]
      return [g(['https://x.com/'], 90)]
    }
    const out = await buildGscMonth({ property: 'sc-domain:x.com', query, span: monthSpan('2026-10'), firmName: 'Harbor Pine CPAs', apexes: ['x.com'] })
    expect(out.data.totals.clicks).toBe(120)
    expect(out.data.brand).toBeNull()
    expect(out.unavailable.map((u) => u.section)).toEqual(['brand_split'])
    expect(out.data.queries[0].query).toBe('dental cpa')
    expect(calls.every((c) => c.startDate === '2026-10-01' && c.endDate === '2026-10-31')).toBe(true)
  })
  it('throws when the core totals call fails (month retried, never stored half-empty)', async () => {
    const query = async () => {
      throw new Error('quota')
    }
    await expect(buildGscMonth({ property: 'p', query, span: monthSpan('2026-10'), firmName: null, apexes: [] })).rejects.toThrow('quota')
  })
})

describe('buildGa4Month', () => {
  it('counts inquiry events, per-page events, AI sources and LinkedIn', async () => {
    const report = async (req: Ga4ReportRequest): Promise<Ga4Row[]> => {
      const dims = req.dimensions.map((d) => d.name).join(',')
      const filter = JSON.stringify(req.dimensionFilter ?? '')
      if (dims === '' && filter.includes('linkedin')) return [r([], [31])]
      if (dims === '') return [r([], [500, 660, 410])]
      if (dims === 'eventName') return [r(['generate_lead'], [9]), r(['newsletter_signup'], [1]), r(['phone_click'], [5]), r(['email_click'], [1])]
      if (dims === 'pagePath,eventName') return [r(['/tax', 'generate_lead'], [4]), r(['/tax', 'phone_click'], [1])]
      if (dims === 'pagePath') return [r(['/services/tax'], [140])]
      if (dims === 'sessionSource') return [r(['chatgpt.com'], [21])]
      if (dims === 'sessionSource,eventName') return [r(['chatgpt.com', 'generate_lead'], [2])]
      return []
    }
    const { data, unavailable } = await buildGa4Month({ propertyId: '1', report, span: monthSpan('2026-11') })
    expect(unavailable).toEqual([])
    expect(data.totals).toEqual({ users: 500, sessions: 660, engagedSessions: 410 })
    expect(inquiriesOf(data.events)).toBe(14)
    expect(data.eventPages).toEqual([{ page: '/tax', generate_lead: 4, newsletter_signup: 0, phone_click: 1, email_click: 0 }])
    expect(data.aiSources[0]).toMatchObject({ source: 'chatgpt.com', sessions: 21, generate_lead: 2 })
    expect(data.linkedinSessions).toBe(31)
  })
})

describe('buildBingMonth', () => {
  const daily = [
    { date: '2026-09-01', clicks: 1, impressions: 10 },
    { date: '2026-09-30', clicks: 2, impressions: 20 },
    { date: '2026-10-31', clicks: 3, impressions: 30 },
  ]
  it('sums a month wholly inside the series', () => {
    expect(buildBingMonth({ siteUrl: 's', daily, span: monthSpan('2026-09') })?.data).toMatchObject({ clicks: 3, impressions: 30 })
  })
  it('returns null outside the series', () => {
    expect(buildBingMonth({ siteUrl: 's', daily, span: monthSpan('2026-08') })).toBeNull()
    expect(buildBingMonth({ siteUrl: 's', daily, span: monthSpan('2026-11') })).toBeNull()
  })
})
