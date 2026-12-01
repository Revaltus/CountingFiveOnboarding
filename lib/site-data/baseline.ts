// Build the size-capped baseline snapshot for each source. Every section is
// pulled on its own: one that fails lands in `unavailable` with the reason and
// the rest still save. Nothing is ever estimated or carried forward.
import { AI_CHANNEL_REGEX } from '@/lib/content/measurement-constants'
import { queryAll, type GscQueryFn, type GscRow } from './gsc'
import { dim, met, type Ga4ReportFn } from './ga4'
import { parseBingDate, type BingCallFn } from './bing'
import { GoogleApiError } from './google-auth'
import type {
  BingBaseline,
  DateWindow,
  Ga4Baseline,
  GscBaseline,
  SearchRow,
  SourceSnapshot,
  UnavailableSection,
} from './types'

export const CAPS = {
  monthPages: 200,
  topQueries: 500,
  pageQueryPages: 200,
  queriesPerPage: 5,
  pageQueryRows: 50_000,
  sourceMedium: 50,
  landingPages: 200,
  aiLandingPages: 100,
  cities: 50,
  bingQueries: 200,
  bingPages: 200,
} as const

const NOT_IN_API_CHECKED = '2026-11-30'

// ---------------------------------------------------------------- dates

export const iso = (d: Date) => d.toISOString().slice(0, 10)

export function addDays(d: Date, n: number): Date {
  const out = new Date(d)
  out.setUTCDate(out.getUTCDate() + n)
  return out
}

export function addMonths(d: Date, n: number): Date {
  const out = new Date(d)
  out.setUTCMonth(out.getUTCMonth() + n)
  return out
}

/** GSC: 16 months back, ending 3 days ago (final data lags ~2–3 days). */
export function gscWindow(now: Date): DateWindow {
  const end = addDays(now, -3)
  return { start: iso(addDays(addMonths(end, -16), 1)), end: iso(end) }
}

/** GA4: 13 months back, ending yesterday (today is a partial day). */
export function ga4Window(now: Date): DateWindow {
  const end = addDays(now, -1)
  return { start: iso(addDays(addMonths(end, -13), 1)), end: iso(end) }
}

/** Calendar-month slices of a window, clipped to its ends. */
export function monthSlices(w: DateWindow): Array<{ month: string; start: string; end: string }> {
  const out: Array<{ month: string; start: string; end: string }> = []
  let cursor = new Date(`${w.start.slice(0, 7)}-01T00:00:00Z`)
  const last = new Date(`${w.end}T00:00:00Z`)
  while (cursor <= last) {
    const next = addMonths(cursor, 1)
    const sliceStart = iso(cursor) < w.start ? w.start : iso(cursor)
    const monthEnd = iso(addDays(next, -1))
    out.push({ month: iso(cursor).slice(0, 7), start: sliceStart, end: monthEnd > w.end ? w.end : monthEnd })
    cursor = next
  }
  return out
}

// ---------------------------------------------------------------- brand

const GENERIC = new Set([
  'the', 'and', 'of', 'cpa', 'cpas', 'llc', 'llp', 'pc', 'pllc', 'pa', 'inc', 'ltd', 'co', 'company',
  'group', 'advisors', 'advisory', 'accounting', 'accountants', 'consulting', 'partners', 'associates',
  'tax', 'services', 'financial', 'firm',
])

/**
 * Distinctive brand words from the firm name, plus the domain stem
 * ("Abramson Company LLC" + abramsoncpa.com → ["abramson", "abramsoncpa"]).
 */
export function brandTerms(firmName: string | null | undefined, apexes: string[]): string[] {
  const words = (firmName ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !GENERIC.has(w))
  const stems = apexes.map((a) => a.split('.')[0]).filter((s) => s.length >= 3)
  return [...new Set([...words, ...stems])].slice(0, 6)
}

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ---------------------------------------------------------------- helpers

export async function section<T>(
  name: string,
  unavailable: UnavailableSection[],
  fn: () => Promise<T>,
  fallback: T
): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    // Google's error text can name other properties; the stored reason is shown to staff.
    if (err instanceof GoogleApiError) console.warn(`[site-data] section ${name}:`, err.message)
    const reason = err instanceof GoogleApiError ? `Google API error (${err.status})` : err instanceof Error ? err.message.slice(0, 200) : 'failed'
    unavailable.push({ section: name, reason })
    return fallback
  }
}

export const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places

export function searchRow(r: GscRow): SearchRow {
  return { clicks: r.clicks, impressions: r.impressions, ctr: round(r.ctr, 4), position: round(r.position, 1) }
}

// ---------------------------------------------------------------- GSC

export async function buildGscBaseline(args: {
  property: string
  query: GscQueryFn
  now: Date
  firmName: string | null
  apexes: string[]
}): Promise<SourceSnapshot<GscBaseline>> {
  const { property, query, now } = args
  const window = gscWindow(now)
  const unavailable: UnavailableSection[] = []
  const base = { startDate: window.start, endDate: window.end }

  const daily = await section(
    'daily',
    unavailable,
    async () =>
      (await queryAll(query, { ...base, dimensions: ['date'] }, 1000)).map((r) => ({
        date: r.keys?.[0] ?? '',
        ...searchRow(r),
      })),
    []
  )

  const months = await section(
    'pages_by_month',
    unavailable,
    async () => {
      const out: GscBaseline['months'] = []
      for (const m of monthSlices(window)) {
        const rows = await query({ startDate: m.start, endDate: m.end, dimensions: ['page'], rowLimit: CAPS.monthPages })
        out.push({ month: m.month, pages: rows.map((r) => ({ page: r.keys?.[0] ?? '', ...searchRow(r) })) })
      }
      return out
    },
    []
  )

  const topQueries = await section(
    'top_queries',
    unavailable,
    async () =>
      (await query({ ...base, dimensions: ['query'], rowLimit: CAPS.topQueries })).map((r) => ({
        query: r.keys?.[0] ?? '',
        ...searchRow(r),
      })),
    []
  )

  const pageQueries = await section(
    'page_queries',
    unavailable,
    async () => groupPageQueries(await queryAll(query, { ...base, dimensions: ['page', 'query'] }, CAPS.pageQueryRows)),
    []
  )

  const totalsRow = await section('totals', unavailable, async () => (await query({ ...base, dimensions: [] }))[0], undefined)
  // Never estimate: with both the totals query and the daily rows failed there
  // is no number to store, not a zero.
  const dailyFailed = unavailable.some((u) => u.section === 'daily')
  const totals = totalsRow
    ? { clicks: totalsRow.clicks, impressions: totalsRow.impressions }
    : dailyFailed
      ? null
      : { clicks: daily.reduce((s, d) => s + d.clicks, 0), impressions: daily.reduce((s, d) => s + d.impressions, 0) }

  const terms = brandTerms(args.firmName, args.apexes)
  const brand = terms.length
    ? await section(
        'brand_split',
        unavailable,
        async () => {
          const [b] = await query({
            ...base,
            dimensions: [],
            dimensionFilterGroups: [
              { filters: [{ dimension: 'query', operator: 'includingRegex', expression: terms.map(escapeRe).join('|') }] },
            ],
          })
          const clicks = b?.clicks ?? 0
          const impressions = b?.impressions ?? 0
          return {
            terms,
            clicks,
            impressions,
            otherClicks: totals ? Math.max(0, totals.clicks - clicks) : 0,
            otherImpressions: totals ? Math.max(0, totals.impressions - impressions) : 0,
          }
        },
        null
      )
    : null

  unavailable.push({
    section: 'genai_impressions',
    reason: `Not in the Search Console API (UI only; checked ${NOT_IN_API_CHECKED})`,
  })

  return { window, unavailable, data: { property, window, totals, daily, months, topQueries, pageQueries, brand } }
}

/** Top N pages by clicks, each with its top queries. */
export function groupPageQueries(rows: GscRow[]): GscBaseline['pageQueries'] {
  const byPage = new Map<string, { clicks: number; impressions: number; queries: GscBaseline['pageQueries'][number]['queries'] }>()
  for (const r of rows) {
    const [page, q] = [r.keys?.[0] ?? '', r.keys?.[1] ?? '']
    const entry = byPage.get(page) ?? { clicks: 0, impressions: 0, queries: [] }
    entry.clicks += r.clicks
    entry.impressions += r.impressions
    entry.queries.push({ query: q, ...searchRow(r) })
    byPage.set(page, entry)
  }
  return [...byPage.entries()]
    .sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions)
    .slice(0, CAPS.pageQueryPages)
    .map(([page, e]) => ({
      page,
      queries: e.queries
        .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
        .slice(0, CAPS.queriesPerPage),
    }))
}

// ---------------------------------------------------------------- GA4

const TRAFFIC = [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'keyEvents' }]
const bySessions = [{ metric: { metricName: 'sessions' }, desc: true }]
const aiFilter = (field: string) => ({
  filter: { fieldName: field, stringFilter: { matchType: 'PARTIAL_REGEXP', value: AI_CHANNEL_REGEX, caseSensitive: false } },
})

export async function buildGa4Baseline(args: {
  propertyId: string
  report: Ga4ReportFn
  now: Date
}): Promise<SourceSnapshot<Ga4Baseline>> {
  const { propertyId, report, now } = args
  const window = ga4Window(now)
  const unavailable: UnavailableSection[] = []
  const dateRanges = [{ startDate: window.start, endDate: window.end }]
  const traffic = (r: Parameters<typeof met>[0], offset: number) => ({
    sessions: met(r, offset),
    engagedSessions: met(r, offset + 1),
    keyEvents: met(r, offset + 2),
  })

  const monthly = await section(
    'monthly',
    unavailable,
    async () =>
      (
        await report({
          dateRanges,
          dimensions: [{ name: 'yearMonth' }],
          metrics: [{ name: 'activeUsers' }, ...TRAFFIC],
          orderBys: [{ dimension: { dimensionName: 'yearMonth' } }],
        })
      ).map((r) => {
        const ym = dim(r, 0)
        return { month: `${ym.slice(0, 4)}-${ym.slice(4, 6)}`, users: met(r, 0), ...traffic(r, 1) }
      }),
    []
  )

  const sourceMedium = await section(
    'source_medium',
    unavailable,
    async () =>
      (
        await report({ dateRanges, dimensions: [{ name: 'sessionSourceMedium' }], metrics: TRAFFIC, orderBys: bySessions, limit: CAPS.sourceMedium })
      ).map((r) => ({ sourceMedium: dim(r, 0), ...traffic(r, 0) })),
    []
  )

  const landingPages = await section(
    'landing_pages',
    unavailable,
    async () =>
      (
        await report({
          dateRanges,
          dimensions: [{ name: 'landingPage' }],
          metrics: [...TRAFFIC, { name: 'userEngagementDuration' }],
          orderBys: bySessions,
          limit: CAPS.landingPages,
        })
      ).map((r) => {
        const t = traffic(r, 0)
        return { page: dim(r, 0), ...t, avgEngagementSeconds: t.sessions ? round(met(r, 3) / t.sessions, 1) : 0 }
      }),
    []
  )

  const aiByMonth = await section(
    'ai_sessions',
    unavailable,
    async () =>
      (
        await report({
          dateRanges,
          dimensions: [{ name: 'yearMonth' }, { name: 'sessionSource' }],
          metrics: TRAFFIC,
          dimensionFilter: aiFilter('sessionSource'),
          limit: 1000,
        })
      ).map((r) => {
        const ym = dim(r, 0)
        return { month: `${ym.slice(0, 4)}-${ym.slice(4, 6)}`, source: dim(r, 1), ...traffic(r, 0) }
      }),
    []
  )

  const aiLanding = await section(
    'ai_landing_pages',
    unavailable,
    async () =>
      (
        await report({
          dateRanges,
          dimensions: [{ name: 'sessionSource' }, { name: 'landingPage' }],
          metrics: TRAFFIC,
          dimensionFilter: aiFilter('sessionSource'),
          orderBys: bySessions,
          limit: CAPS.aiLandingPages,
        })
      ).map((r) => ({ source: dim(r, 0), page: dim(r, 1), ...traffic(r, 0) })),
    []
  )

  const cities = await section(
    'cities',
    unavailable,
    async () =>
      (await report({ dateRanges, dimensions: [{ name: 'city' }], metrics: [{ name: 'sessions' }], orderBys: bySessions, limit: CAPS.cities })).map(
        (r) => ({ city: dim(r, 0), sessions: met(r, 0) })
      ),
    []
  )

  const devices = await section(
    'devices',
    unavailable,
    async () =>
      (await report({ dateRanges, dimensions: [{ name: 'deviceCategory' }], metrics: [{ name: 'sessions' }], orderBys: bySessions })).map((r) => ({
        device: dim(r, 0),
        sessions: met(r, 0),
      })),
    []
  )

  return {
    window,
    unavailable,
    data: {
      propertyId,
      window,
      monthly,
      sourceMedium,
      landingPages,
      ai: { regex: AI_CHANNEL_REGEX, byMonth: aiByMonth, landingPages: aiLanding },
      cities,
      devices,
    },
  }
}

// ---------------------------------------------------------------- Bing

interface BingTrafficRow {
  Date: string
  Clicks: number
  Impressions: number
}
interface BingQueryRow {
  Query: string
  Clicks: number
  Impressions: number
  AvgImpressionPosition?: number
}

/** Bing's daily clicks/impressions over its own recent window, oldest first. */
export async function fetchBingDaily(siteUrl: string, call: BingCallFn): Promise<BingBaseline['daily']> {
  return ((await call<BingTrafficRow[]>('GetRankAndTrafficStats', { siteUrl })) ?? [])
    .map((r) => ({ date: parseBingDate(r.Date) ?? '', clicks: r.Clicks ?? 0, impressions: r.Impressions ?? 0 }))
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date))
}

export async function buildBingBaseline(args: { siteUrl: string; call: BingCallFn }): Promise<SourceSnapshot<BingBaseline>> {
  const { siteUrl, call } = args
  const unavailable: UnavailableSection[] = []

  const daily = await section('daily', unavailable, () => fetchBingDaily(siteUrl, call), [])

  const aggregate = (rows: BingQueryRow[]) => {
    const m = new Map<string, { clicks: number; impressions: number; posWeight: number }>()
    for (const r of rows) {
      const e = m.get(r.Query) ?? { clicks: 0, impressions: 0, posWeight: 0 }
      e.clicks += r.Clicks ?? 0
      e.impressions += r.Impressions ?? 0
      e.posWeight += (r.AvgImpressionPosition ?? 0) * (r.Impressions ?? 0)
      m.set(r.Query, e)
    }
    return [...m.entries()].sort((a, b) => b[1].clicks - a[1].clicks || b[1].impressions - a[1].impressions)
  }

  const queries = await section(
    'queries',
    unavailable,
    async () =>
      aggregate((await call<BingQueryRow[]>('GetQueryStats', { siteUrl })) ?? [])
        .slice(0, CAPS.bingQueries)
        .map(([query, e]) => ({
          query,
          clicks: e.clicks,
          impressions: e.impressions,
          avgPosition: e.impressions ? round(e.posWeight / e.impressions, 1) : 0,
        })),
    []
  )

  const pages = await section(
    'pages',
    unavailable,
    async () =>
      aggregate((await call<BingQueryRow[]>('GetPageStats', { siteUrl })) ?? [])
        .slice(0, CAPS.bingPages)
        .map(([page, e]) => ({ page, clicks: e.clicks, impressions: e.impressions })),
    []
  )

  unavailable.push({
    section: 'ai_citations',
    reason: `Not in the Bing Webmaster API (AI Performance is UI/CSV only; checked ${NOT_IN_API_CHECKED})`,
  })

  const window: DateWindow = daily.length
    ? { start: daily[0].date, end: daily[daily.length - 1].date }
    : { start: iso(new Date()), end: iso(new Date()) }
  return {
    window,
    unavailable,
    data: {
      siteUrl,
      window,
      totals: unavailable.some((u) => u.section === 'daily')
        ? null
        : { clicks: daily.reduce((s, d) => s + d.clicks, 0), impressions: daily.reduce((s, d) => s + d.impressions, 0) },
      daily,
      queries,
      pages,
    },
  }
}
