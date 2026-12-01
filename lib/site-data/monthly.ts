// One calendar month per source (mig 090). Pre-launch months ARE the baseline,
// so these builders run for history and for every new month alike. A failed
// core section throws (the month is retried later, never stored half-empty);
// a failed secondary section lands in `unavailable`. Nothing is estimated.
import { AI_CHANNEL_REGEX } from '@/lib/content/measurement-constants'
import { addDays, addMonths, brandTerms, escapeRe, iso, section, searchRow } from './baseline'
import { queryAll, type GscQueryFn } from './gsc'
import { dim, met, type Ga4ReportFn, type Ga4Row } from './ga4'
import {
  INQUIRY_EVENTS,
  type BingMonth,
  type EventCounts,
  type Ga4Month,
  type GscMonth,
  type InquiryEvent,
  type SiteDataSource,
  type UnavailableSection,
} from './types'

export const MONTHLY_CAPS = { queries: 1000, pages: 500, eventPages: 300, pageViews: 500, aiSources: 30 } as const

/** Months of pre-launch history that form the baseline. */
export const BASELINE_MONTHS = 12
/** GSC keeps 16 months; only months wholly inside that are trustworthy. */
const GSC_RETENTION_MONTHS = 16
/** A month is complete from this day of the next month (GSC lags ~3 days). */
const COMPLETE_ON_DAY = 4

export interface MonthSpan {
  month: string // YYYY-MM
  start: string // YYYY-MM-DD
  end: string
}

export function monthSpan(month: string): MonthSpan {
  const first = new Date(`${month}-01T00:00:00Z`)
  return { month, start: iso(first), end: iso(addDays(addMonths(first, 1), -1)) }
}

export function shiftMonth(month: string, n: number): string {
  return iso(addMonths(new Date(`${month}-01T00:00:00Z`), n)).slice(0, 7)
}

/** The latest month whose data is final as of `now`. */
export function lastCompleteMonth(now: Date): string {
  const thisMonth = iso(now).slice(0, 7)
  return shiftMonth(thisMonth, now.getUTCDate() >= COMPLETE_ON_DAY ? -1 : -2)
}

export function monthRange(from: string, to: string): string[] {
  const out: string[] = []
  for (let m = from; m <= to; m = shiftMonth(m, 1)) out.push(m)
  return out
}

/**
 * Months a source should hold: 12 before the launch month through the last
 * complete month (or the last 13 complete months while launch is unset, so
 * pre-launch history is saved before GSC's 16-month window drops it), clipped
 * to the source's own earliest trustworthy month. Oldest first.
 */
export function wantedMonths(args: {
  now: Date
  launchDate: string | null
  earliest: string | null
}): string[] {
  const last = lastCompleteMonth(args.now)
  let first = args.launchDate ? shiftMonth(args.launchDate.slice(0, 7), -BASELINE_MONTHS) : shiftMonth(last, -BASELINE_MONTHS)
  if (args.earliest && args.earliest > first) first = args.earliest
  return first > last ? [] : monthRange(first, last)
}

/** Earliest full month still inside GSC's retention window. */
export function gscEarliestMonth(now: Date): string {
  return shiftMonth(iso(now).slice(0, 7), -GSC_RETENTION_MONTHS + 1)
}

/** First full month after the GA4 property was created. */
export function ga4EarliestMonth(createTime: string | null): string | null {
  if (!createTime || !/^\d{4}-\d{2}/.test(createTime)) return null
  return shiftMonth(createTime.slice(0, 7), 1)
}

export function missingMonths(wanted: string[], have: ReadonlySet<string>, source: SiteDataSource): string[] {
  return wanted.filter((m) => !have.has(`${source}:${m}`))
}

// ---------------------------------------------------------------- GSC

export async function buildGscMonth(args: {
  property: string
  query: GscQueryFn
  span: MonthSpan
  firmName: string | null
  apexes: string[]
}): Promise<{ data: GscMonth; unavailable: UnavailableSection[] }> {
  const { query, span } = args
  const base = { startDate: span.start, endDate: span.end }
  const unavailable: UnavailableSection[] = []

  const [totalsRow] = await query({ ...base, dimensions: [] })
  const totals = totalsRow ? searchRow(totalsRow) : { clicks: 0, impressions: 0, ctr: 0, position: 0 }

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
          return { terms, clicks: b?.clicks ?? 0, impressions: b?.impressions ?? 0 }
        },
        null
      )
    : null

  const queries = await section(
    'queries',
    unavailable,
    async () =>
      (await queryAll(query, { ...base, dimensions: ['query'] }, MONTHLY_CAPS.queries)).map((r) => ({
        query: r.keys?.[0] ?? '',
        ...searchRow(r),
      })),
    []
  )

  const pages = await section(
    'pages',
    unavailable,
    async () =>
      (await queryAll(query, { ...base, dimensions: ['page'] }, MONTHLY_CAPS.pages)).map((r) => ({
        page: r.keys?.[0] ?? '',
        ...searchRow(r),
      })),
    []
  )

  return { data: { property: args.property, month: span.month, totals, brand, queries, pages }, unavailable }
}

// ---------------------------------------------------------------- GA4

const zeroEvents = (): EventCounts => ({ generate_lead: 0, newsletter_signup: 0, phone_click: 0, email_click: 0 })

const eventFilter = {
  filter: { fieldName: 'eventName', inListFilter: { values: [...INQUIRY_EVENTS] } },
}
const regexFilter = (field: string, value: string) => ({
  filter: { fieldName: field, stringFilter: { matchType: 'PARTIAL_REGEXP', value, caseSensitive: false } },
})

/** Fold `[key, eventName] → eventCount` rows into per-key event counts. */
function foldEvents(rows: Ga4Row[]): Map<string, EventCounts> {
  const out = new Map<string, EventCounts>()
  for (const r of rows) {
    const key = dim(r, 0)
    const ev = dim(r, 1) as InquiryEvent
    if (!INQUIRY_EVENTS.includes(ev)) continue
    const e = out.get(key) ?? zeroEvents()
    e[ev] += met(r, 0)
    out.set(key, e)
  }
  return out
}

export async function buildGa4Month(args: {
  propertyId: string
  report: Ga4ReportFn
  span: MonthSpan
}): Promise<{ data: Ga4Month; unavailable: UnavailableSection[] }> {
  const { report, span } = args
  const dateRanges = [{ startDate: span.start, endDate: span.end }]
  const unavailable: UnavailableSection[] = []

  const [t] = await report({
    dateRanges,
    dimensions: [],
    metrics: [{ name: 'activeUsers' }, { name: 'sessions' }, { name: 'engagedSessions' }],
  })
  const totals = t ? { users: met(t, 0), sessions: met(t, 1), engagedSessions: met(t, 2) } : { users: 0, sessions: 0, engagedSessions: 0 }

  const events = await section(
    'events',
    unavailable,
    async () => {
      const rows = await report({ dateRanges, dimensions: [{ name: 'eventName' }], metrics: [{ name: 'eventCount' }], dimensionFilter: eventFilter })
      const e = zeroEvents()
      for (const r of rows) {
        const ev = dim(r, 0) as InquiryEvent
        if (INQUIRY_EVENTS.includes(ev)) e[ev] += met(r, 0)
      }
      return e
    },
    zeroEvents()
  )

  const eventPages = await section(
    'event_pages',
    unavailable,
    async () => {
      const rows = await report({
        dateRanges,
        dimensions: [{ name: 'pagePath' }, { name: 'eventName' }],
        metrics: [{ name: 'eventCount' }],
        dimensionFilter: eventFilter,
        limit: MONTHLY_CAPS.eventPages * INQUIRY_EVENTS.length,
      })
      return [...foldEvents(rows).entries()].map(([page, e]) => ({ page, ...e })).slice(0, MONTHLY_CAPS.eventPages)
    },
    []
  )

  const pageViews = await section(
    'page_views',
    unavailable,
    async () =>
      (
        await report({
          dateRanges,
          dimensions: [{ name: 'pagePath' }],
          metrics: [{ name: 'screenPageViews' }],
          orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
          limit: MONTHLY_CAPS.pageViews,
        })
      ).map((r) => ({ page: dim(r, 0), views: met(r, 0) })),
    []
  )

  const aiSources = await section(
    'ai_sources',
    unavailable,
    async () => {
      const ai = regexFilter('sessionSource', AI_CHANNEL_REGEX)
      const [sess, ev] = await Promise.all([
        report({
          dateRanges,
          dimensions: [{ name: 'sessionSource' }],
          metrics: [{ name: 'sessions' }],
          dimensionFilter: ai,
          limit: MONTHLY_CAPS.aiSources,
        }),
        report({
          dateRanges,
          dimensions: [{ name: 'sessionSource' }, { name: 'eventName' }],
          metrics: [{ name: 'eventCount' }],
          dimensionFilter: { andGroup: { expressions: [ai, eventFilter] } },
          limit: MONTHLY_CAPS.aiSources * INQUIRY_EVENTS.length,
        }),
      ])
      const byEvents = foldEvents(ev)
      return sess.map((r) => ({ source: dim(r, 0), sessions: met(r, 0), ...(byEvents.get(dim(r, 0)) ?? zeroEvents()) }))
    },
    []
  )

  const linkedinSessions = await section(
    'linkedin',
    unavailable,
    async () => {
      const rows = await report({
        dateRanges,
        dimensions: [],
        metrics: [{ name: 'sessions' }],
        dimensionFilter: regexFilter('sessionSource', 'linkedin|lnkd\\.in'),
      })
      return rows[0] ? met(rows[0], 0) : 0
    },
    0
  )

  return {
    data: { propertyId: args.propertyId, month: span.month, totals, events, eventPages, pageViews, aiSources, linkedinSessions },
    unavailable,
  }
}

// ---------------------------------------------------------------- Bing

/**
 * Bing has no date parameters: the daily series covers its own recent window.
 * Only months wholly inside that window are built; others return null.
 */
export function buildBingMonth(args: {
  siteUrl: string
  daily: Array<{ date: string; clicks: number; impressions: number }>
  span: MonthSpan
}): { data: BingMonth; unavailable: UnavailableSection[] } | null {
  const { daily, span } = args
  if (!daily.length || daily[0].date > span.start || daily[daily.length - 1].date < span.end) return null
  const inMonth = daily.filter((d) => d.date >= span.start && d.date <= span.end)
  return {
    data: {
      siteUrl: args.siteUrl,
      month: span.month,
      clicks: inMonth.reduce((s, d) => s + d.clicks, 0),
      impressions: inMonth.reduce((s, d) => s + d.impressions, 0),
    },
    unavailable: [],
  }
}
