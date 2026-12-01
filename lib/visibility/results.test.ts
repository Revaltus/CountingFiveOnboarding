import { describe, expect, it } from 'vitest'
import type { Ga4Month, GscMonth, MonthlyRow } from '@/lib/site-data/types'
import type { SessionSchema } from '@/types/session-schema'
import { changeRingT } from './arc-geometry'
import { buildClassifier, buildResultsLayer, changePct, pathOf, withProbe } from './results'

const schema = {
  business: { name: 'Harbor & Pine CPAs' },
  niches: [
    { name: 'Dental Practices', keywords: ['dentist'] },
    { name: 'Construction', status: 'dropped' },
  ],
  services: [{ name: 'Tax Planning', description: '', offerings: [] }],
} as unknown as SessionSchema

const gsc = (month: string, clicks: number, extra: Partial<GscMonth> = {}): MonthlyRow => ({
  source: 'gsc',
  month,
  unavailable: [],
  data: {
    property: 'sc-domain:x.com',
    month,
    totals: { clicks, impressions: clicks * 40, ctr: 0.02, position: 18 },
    brand: { terms: ['harbor'], clicks: Math.round(clicks / 2), impressions: 100 },
    queries: [
      { query: 'dental cpa near me', clicks: Math.round(clicks / 10), impressions: 300, ctr: 0, position: 8 },
      { query: 'harbor pine careers', clicks: 2, impressions: 20, ctr: 0, position: 1 },
    ],
    pages: [],
    ...extra,
  } satisfies GscMonth,
})

const ga4 = (month: string, sessions: number, leads = 0, extra: Partial<Ga4Month> = {}): MonthlyRow => ({
  source: 'ga4',
  month,
  unavailable: [],
  data: {
    propertyId: '1',
    month,
    totals: { users: sessions, sessions, engagedSessions: sessions },
    events: { generate_lead: leads, newsletter_signup: 0, phone_click: 0, email_click: 0 },
    eventPages: leads ? [{ page: '/industries/dental-practices', generate_lead: leads, newsletter_signup: 0, phone_click: 0, email_click: 0 }] : [],
    pageViews: [
      { page: '/services/tax-planning', views: sessions / 2 },
      { page: '/careers', views: 30 },
      { page: '/about-us/', views: 10 },
    ],
    aiSources: [{ source: 'chatgpt.com', sessions: 4, generate_lead: 0, newsletter_signup: 0, phone_click: 0, email_click: 0 }],
    linkedinSessions: 5,
    ...extra,
  } satisfies Ga4Month,
})

// Launch Aug 2026: baseline = Aug 2025 – Jul 2026.
const preLaunch = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07']
const rows: MonthlyRow[] = [
  ...preLaunch.map((m) => gsc(m, 100)),
  ...preLaunch.map((m) => ga4(m, 400)),
  gsc('2026-10', 130),
  ga4('2026-10', 500, 6),
  gsc('2026-11', 150),
  ga4('2026-11', 600, 10),
]

const build = (over: Partial<Parameters<typeof buildResultsLayer>[0]> = {}) =>
  buildResultsLayer({ month: '2026-11', launchDate: '2026-08-18', rows, connected: ['gsc', 'ga4'], schema, brandTerms: ['harbor'], ...over })

describe('changePct', () => {
  it('handles zero and lower-is-better', () => {
    expect(changePct(150, 100)).toBe(50)
    expect(changePct(0, 0)).toBe(0)
    expect(changePct(5, 0)).toBeNull()
    expect(changePct(14, 18, true)).toBeCloseTo(22.2)
  })
})

describe('classifier', () => {
  const c = buildClassifier(schema, ['harbor'])
  it('matches active niches only, by stem', () => {
    expect(c.isNicheQuery('dental accountant')).toBe(true)
    expect(c.isNicheQuery('dentists tax')).toBe(true)
    expect(c.isNicheQuery('construction cpa')).toBe(false)
  })
  it('classifies old and new paths', () => {
    expect(c.isNichePath(pathOf('https://x.com/industries/anything/'))).toBe(true)
    expect(c.isServicePath('/what-we-do/payroll')).toBe(true)
    expect(c.isServicePath('/tax-planning')).toBe(true)
    expect(c.isTalentPath('/join-our-team')).toBe(true)
    expect(c.isTalentPath('/blog/tax-tips')).toBe(false)
  })
  it('careers queries need the firm name', () => {
    expect(c.isCareersQuery('harbor pine jobs')).toBe(true)
    expect(c.isCareersQuery('accounting jobs')).toBe(false)
  })
})

describe('buildResultsLayer', () => {
  it('compares the report month with the pre-launch average and the prior month', () => {
    const l = build()
    const clicks = l.audiences.search.headline!
    expect(clicks).toMatchObject({ id: 'gsc_clicks', value: 150, prior: 130, baselineAvg: 100, changePct: 50 })
    expect(clicks.series.map((s) => s.month)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11'])
    expect(l.baselineRange).toEqual({ from: '2025-11', to: '2026-07' }) // only the months with data
  })
  it('inquiries have no baseline when the old site sent no events', () => {
    const inq = build().audiences.prospects.headline!
    expect(inq.value).toBe(10)
    expect(inq.baselineAvg).toBeNull()
    expect(inq.changePct).toBeNull()
  })
  it('counts audiences ahead of baseline among those measurable', () => {
    const l = build()
    // search +50%, niche +50%, talent flat (40 views both), ai flat → 2 ahead of 4 measurable.
    expect(l.measurable).toBe(4)
    expect(l.ahead).toBe(2)
  })
  it('needs at least 3 baseline months', () => {
    const few = rows.filter((r) => !(r.source === 'gsc' && r.month < '2026-06'))
    expect(build({ rows: few }).audiences.search.headline!.baselineAvg).toBeNull()
  })
  it('omits disconnected sources and reports uncaptured months', () => {
    const l = build({ connected: ['gsc'] })
    expect(l.audiences.prospects.headline).toBeNull()
    expect(l.unavailable).toContain("Google Analytics isn't connected")
    const missing = build({ month: '2026-12' })
    expect(missing.unavailable.some((u) => u.includes("December hasn't been captured"))).toBe(true)
  })
  it('a section that failed at capture is unknown, never zero', () => {
    const broken = rows.map((r) =>
      r.source === 'ga4' && r.month === '2026-11' ? { ...r, unavailable: [{ section: 'events', reason: 'quota' }] } : r
    )
    const l = build({ rows: broken })
    expect(l.audiences.prospects.headline).toBeNull()
    expect(l.unavailable).toContain("Google Analytics: events couldn't be read")
    // A failed baseline month drops out of the average instead of pulling it down.
    const baseBroken = rows.map((r) =>
      r.source === 'gsc' && r.month === '2025-11' ? { ...r, unavailable: [{ section: 'queries', reason: 'x' }], data: { ...(r.data as GscMonth), queries: [] } } : r
    )
    expect(build({ rows: baseBroken }).audiences.niche.headline!.baselineAvg).toBe(10)
  })

  it('lists tracked industries and the top inquiry page', () => {
    const l = build()
    expect(l.audiences.niche.note).toBe('Industries tracked: Dental Practices')
    expect(l.audiences.prospects.note).toContain('/industries/dental-practices (10)')
  })
  it('withProbe adds the AI mention ratio', () => {
    const probe = [
      { question: 'a', kind: 'discovery' as const, mentioned: true, snippet: '', citedUrl: null },
      { question: 'b', kind: 'discovery' as const, mentioned: false, snippet: '', citedUrl: null },
    ]
    const m = withProbe(build(), probe, null).audiences.ai.metrics.at(-1)!
    expect(m).toMatchObject({ id: 'ai_mentions', value: 1, outOf: 2, prior: null })
  })
})

describe('changeRingT', () => {
  it('maps change onto the three rings', () => {
    expect(changeRingT(null)).toBe(0.5)
    expect(changeRingT(-60)).toBe(0)
    expect(changeRingT(-10)).toBeCloseTo(1 / 3)
    expect(changeRingT(0)).toBeCloseTo(0.5)
    expect(changeRingT(10)).toBeCloseTo(2 / 3)
    expect(changeRingT(150)).toBe(1)
    expect(changeRingT(900)).toBe(1)
  })
})
