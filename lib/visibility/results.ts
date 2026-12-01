// Results layer: turns stored monthly snapshots into per-audience metrics for
// one report month. PURE (no I/O): the worker loads the rows and passes them in.
//
// Baseline = the monthly average of up to 12 pre-launch months (needs ≥3).
// Inquiry metrics only have a baseline when the old site actually sent those
// events; otherwise they show "no baseline" rather than a fake zero.
import { activeNiches } from '@/lib/content/active-niches'
import { activeServices } from '@/lib/content/active-services'
import { NICHE_HUBS, SERVICE_HUBS } from '@/lib/content/page-hubs'
import { inquiriesOf, type BingMonth, type Ga4Month, type GscMonth, type MonthlyRow, type SiteDataSource } from '@/lib/site-data/types'
import type { SessionSchema } from '@/types/session-schema'
import { AUDIENCE_KEYS } from './audiences'
import { AHEAD_THRESHOLD_PCT, type AudienceResults, type MetricSource, type ResultMetric, type ResultsLayer } from './results-types'
import { classifyPath } from './site-index'
import type { AudienceKey, ProbeResult } from './types'

const MIN_BASELINE_MONTHS = 3
const BASELINE_SPAN = 12
const SERIES_LEN = 6
const PAGE_ONE_MIN_IMPRESSIONS = 10

const SOURCE_LABEL: Record<SiteDataSource, MetricSource> = { gsc: 'Search Console', ga4: 'Google Analytics', bing: 'Bing' }

// ---------------------------------------------------------------- months

function shift(month: string, n: number): string {
  const d = new Date(`${month}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 7)
}

const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })

// ---------------------------------------------------------------- classifiers

export function pathOf(urlOrPath: string): string {
  let p = urlOrPath
  try {
    p = new URL(urlOrPath).pathname
  } catch {
    // already a path
  }
  p = p.toLowerCase().split(/[?#]/)[0]
  return p.length > 1 ? p.replace(/\/+$/, '') : p || '/'
}

const slugify = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

const GENERIC_WORDS = new Set([
  'practices', 'practice', 'businesses', 'business', 'companies', 'company', 'industry', 'industries', 'services',
  'service', 'firms', 'firm', 'organizations', 'organization', 'owners', 'owner', 'small', 'clients', 'professionals',
])

/** Stemmed (trailing-s stripped) distinctive words, 4+ chars. */
function stems(phrase: string): string[] {
  return phrase
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !GENERIC_WORDS.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w))
}

export interface Classifier {
  nicheNames: string[]
  isNicheQuery: (q: string) => boolean
  isNichePath: (path: string) => boolean
  isServicePath: (path: string) => boolean
  isTalentPath: (path: string) => boolean
  isCareersQuery: (q: string) => boolean
}

export function buildClassifier(schema: SessionSchema, brandTerms: string[]): Classifier {
  const niches = activeNiches(schema)
  const nicheStems = [...new Set(niches.flatMap((n) => [n.name, ...(n.keywords ?? [])]).flatMap(stems))]
  const nicheSlugs = niches.map((n) => slugify(n.name)).filter(Boolean)
  const serviceSlugs = activeServices(schema).map((s) => slugify(s.name)).filter(Boolean)
  const words = (q: string) => q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const segments = (p: string) => p.split('/').filter(Boolean)
  const brand = brandTerms.map((t) => t.toLowerCase())

  return {
    nicheNames: niches.map((n) => n.name),
    isNicheQuery: (q) => nicheStems.length > 0 && words(q).some((w) => nicheStems.some((s) => w.startsWith(s))),
    isNichePath: (path) => {
      const segs = segments(path)
      return segs.some((s) => NICHE_HUBS.includes(s)) || nicheSlugs.some((slug) => segs.includes(slug))
    },
    isServicePath: (path) => {
      const segs = segments(path)
      return segs.some((s) => SERVICE_HUBS.includes(s)) || serviceSlugs.some((slug) => segs.includes(slug))
    },
    isTalentPath: (path) => {
      const kind = classifyPath(path)
      return kind === 'careers' || kind === 'team' || kind === 'about'
    },
    isCareersQuery: (q) => {
      const lower = q.toLowerCase()
      return /career|\bjobs?\b|hiring|employment|internship/.test(lower) && (brand.length === 0 || brand.some((b) => lower.includes(b)))
    },
  }
}

// ---------------------------------------------------------------- extractors

type Extract<T> = (d: T, c: Classifier) => number | null
type Get = { gsc?: Extract<GscMonth>; ga4?: Extract<Ga4Month>; bing?: Extract<BingMonth> }

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const inquiryEventsSeen = (d: Ga4Month) => d.events.generate_lead + d.events.phone_click + d.events.email_click > 0

interface MetricSpec {
  id: string
  /** Snapshot sections the value is read from; a month where one failed has no value (not zero). */
  sections: string[]
  label: string
  format: ResultMetric['format']
  source: SiteDataSource
  get: Get
  lowerIsBetter?: boolean
  /** Inquiry metrics: the baseline only counts if the old site sent the events. */
  needsEvents?: boolean
  detail?: (current: unknown, c: Classifier) => string | undefined
}

const SPECS: Record<AudienceKey, MetricSpec[]> = {
  prospects: [
    {
      id: 'inquiries',
      sections: ['events'],
      label: 'Inquiries (forms, calls, emails)',
      format: 'count',
      source: 'ga4',
      needsEvents: true,
      get: { ga4: (d) => inquiriesOf(d.events) },
      detail: (d) => {
        const e = (d as Ga4Month).events
        return `${Math.max(0, e.generate_lead - e.newsletter_signup)} forms · ${e.phone_click} phone clicks · ${e.email_click} email clicks`
      },
    },
    {
      id: 'inquiry_rate',
      sections: ['events'],
      label: 'Inquiry rate',
      format: 'percent',
      source: 'ga4',
      needsEvents: true,
      get: { ga4: (d) => (d.totals.sessions ? (inquiriesOf(d.events) / d.totals.sessions) * 100 : null) },
      detail: () => 'inquiries ÷ visits',
    },
    {
      id: 'service_views',
      sections: ['page_views'],
      label: 'Service page views',
      format: 'count',
      source: 'ga4',
      get: { ga4: (d, c) => sum(d.pageViews.filter((p) => c.isServicePath(pathOf(p.page))).map((p) => p.views)) },
    },
  ],
  niche: [
    {
      id: 'niche_clicks',
      sections: ['queries'],
      label: 'Clicks from industry searches',
      format: 'count',
      source: 'gsc',
      get: { gsc: (d, c) => sum(d.queries.filter((q) => c.isNicheQuery(q.query)).map((q) => q.clicks)) },
    },
    {
      id: 'niche_impressions',
      sections: ['queries'],
      label: 'Industry-search impressions',
      format: 'count',
      source: 'gsc',
      get: { gsc: (d, c) => sum(d.queries.filter((q) => c.isNicheQuery(q.query)).map((q) => q.impressions)) },
    },
    {
      id: 'niche_inquiries',
      sections: ['event_pages'],
      label: 'Inquiries from industry pages',
      format: 'count',
      source: 'ga4',
      needsEvents: true,
      get: { ga4: (d, c) => sum(d.eventPages.filter((p) => c.isNichePath(pathOf(p.page))).map((p) => inquiriesOf(p))) },
    },
  ],
  talent: [
    {
      id: 'talent_views',
      sections: ['page_views'],
      label: 'Careers, team & about views',
      format: 'count',
      source: 'ga4',
      get: { ga4: (d, c) => sum(d.pageViews.filter((p) => c.isTalentPath(pathOf(p.page))).map((p) => p.views)) },
    },
    {
      id: 'careers_clicks',
      sections: ['queries'],
      label: 'Careers & jobs search clicks',
      format: 'count',
      source: 'gsc',
      get: { gsc: (d, c) => sum(d.queries.filter((q) => c.isCareersQuery(q.query)).map((q) => q.clicks)) },
    },
    {
      id: 'linkedin_sessions',
      sections: ['linkedin'],
      label: 'Visits from LinkedIn',
      format: 'count',
      source: 'ga4',
      get: { ga4: (d) => d.linkedinSessions },
    },
  ],
  search: [
    { id: 'gsc_clicks',
      sections: [], label: 'Google clicks', format: 'count', source: 'gsc', get: { gsc: (d) => d.totals.clicks } },
    {
      id: 'nonbrand_clicks',
      sections: ['brand_split'],
      label: "Clicks without the firm's name",
      format: 'count',
      source: 'gsc',
      get: { gsc: (d) => (d.brand ? Math.max(0, d.totals.clicks - d.brand.clicks) : null) },
    },
    {
      id: 'page_one_queries',
      sections: ['queries'],
      label: 'Searches ranking on page 1',
      format: 'count',
      source: 'gsc',
      get: { gsc: (d) => d.queries.filter((q) => q.position <= 10 && q.impressions >= PAGE_ONE_MIN_IMPRESSIONS).length },
      detail: () => `average position ≤ 10, at least ${PAGE_ONE_MIN_IMPRESSIONS} impressions`,
    },
    { id: 'bing_clicks',
      sections: [], label: 'Bing clicks', format: 'count', source: 'bing', get: { bing: (d) => d.clicks } },
    {
      id: 'avg_position',
      sections: [],
      label: 'Average Google position',
      format: 'position',
      source: 'gsc',
      lowerIsBetter: true,
      get: { gsc: (d) => (d.totals.impressions ? d.totals.position : null) },
    },
  ],
  ai: [
    {
      id: 'ai_sessions',
      sections: ['ai_sources'],
      label: 'Visits from AI assistants',
      format: 'count',
      source: 'ga4',
      get: { ga4: (d) => sum(d.aiSources.map((s) => s.sessions)) },
      detail: (d) =>
        (d as Ga4Month).aiSources
          .slice()
          .sort((a, b) => b.sessions - a.sessions)
          .slice(0, 4)
          .map((s) => `${s.source} ${s.sessions}`)
          .join(' · ') || undefined,
    },
    {
      id: 'ai_inquiries',
      sections: ['ai_sources'],
      label: 'Inquiries from AI visits',
      format: 'count',
      source: 'ga4',
      needsEvents: true,
      get: { ga4: (d) => sum(d.aiSources.map((s) => inquiriesOf(s))) },
    },
  ],
}

// ---------------------------------------------------------------- build

export interface BuildResultsInput {
  month: string // YYYY-MM report month
  launchDate: string // YYYY-MM-DD
  rows: MonthlyRow[]
  /** Sources whose connection is currently OK. */
  connected: SiteDataSource[]
  schema: SessionSchema
  brandTerms: string[]
}

export function changePct(value: number | null, base: number | null, lowerIsBetter = false): number | null {
  if (value == null || base == null) return null
  if (base === 0) return value === 0 ? 0 : null
  const pct = ((value - base) / base) * 100
  return Math.round((lowerIsBetter ? -pct : pct) * 10) / 10
}

export function buildResultsLayer(input: BuildResultsInput): ResultsLayer {
  const { month, rows, connected } = input
  const launchMonth = input.launchDate.slice(0, 7)
  const classifier = buildClassifier(input.schema, input.brandTerms)
  const byKey = new Map(rows.map((r) => [`${r.source}:${r.month}`, r]))
  const row = (source: SiteDataSource, m: string) => byKey.get(`${source}:${m}`)
  const baselineMonths: string[] = []
  for (let i = BASELINE_SPAN; i >= 1; i--) baselineMonths.push(shift(launchMonth, -i))
  const seriesMonths: string[] = []
  for (let i = SERIES_LEN - 1; i >= 0; i--) {
    const m = shift(month, -i)
    if (m >= launchMonth) seriesMonths.push(m)
  }

  const valueAt = (spec: MetricSpec, m: string): number | null => {
    const r = row(spec.source, m)
    if (!r) return null
    // A section that failed when the month was captured was stored empty: that is "unknown", never zero.
    if (spec.sections.some((sec) => r.unavailable.some((u) => u.section === sec))) return null
    const fn = spec.get[spec.source] as Extract<unknown> | undefined
    return fn ? fn(r.data, classifier) : null
  }

  const unavailable = new Set<string>()
  const usedSources = new Set<MetricSource>()
  let baselineUsed = false
  // Months that actually fed a baseline average, for an honest range label.
  const usedBaselineMonths = new Set<string>()

  const buildMetric = (spec: MetricSpec): ResultMetric | null => {
    if (!connected.includes(spec.source)) return null
    const current = row(spec.source, month)
    if (!current) {
      unavailable.add(`${SOURCE_LABEL[spec.source]} for ${monthName(month)} hasn't been captured yet`)
      return null
    }
    const value = valueAt(spec, month)
    if (value == null) return null
    usedSources.add(SOURCE_LABEL[spec.source])

    const baseRows = baselineMonths
      .map((m) => row(spec.source, m))
      .filter((r): r is MonthlyRow => !!r && !spec.sections.some((sec) => r.unavailable.some((u) => u.section === sec)))
    const eventsOk = !spec.needsEvents || baseRows.some((r) => inquiryEventsSeen(r.data as Ga4Month))
    const basePairs = eventsOk
      ? baselineMonths.map((m) => [m, valueAt(spec, m)] as const).filter((p): p is readonly [string, number] => p[1] != null)
      : []
    const baseVals = basePairs.map((p) => p[1])
    const baselineAvg = baseVals.length >= MIN_BASELINE_MONTHS ? sum(baseVals) / baseVals.length : null
    if (baselineAvg != null) {
      baselineUsed = true
      for (const [m] of basePairs) usedBaselineMonths.add(m)
    }

    return {
      id: spec.id,
      label: spec.label,
      format: spec.format,
      value: round(value),
      prior: roundOrNull(valueAt(spec, shift(month, -1))),
      baselineAvg: roundOrNull(baselineAvg),
      changePct: changePct(value, baselineAvg, spec.lowerIsBetter),
      ...(spec.lowerIsBetter ? { lowerIsBetter: true } : {}),
      series: seriesMonths.map((m) => ({ month: m, value: roundOrNull(valueAt(spec, m)) })),
      source: SOURCE_LABEL[spec.source],
      ...(spec.detail ? withDetail(spec.detail(current.data, classifier)) : {}),
    }
  }

  const audiences = {} as Record<AudienceKey, AudienceResults>
  for (const key of AUDIENCE_KEYS) {
    const metrics = SPECS[key].map(buildMetric).filter((m): m is ResultMetric => !!m)
    audiences[key] = { headline: metrics.find((m) => m.id === SPECS[key][0].id) ?? null, metrics }
  }
  if (classifier.nicheNames.length) audiences.niche.note = `Industries tracked: ${classifier.nicheNames.join(' · ')}`

  const topInquiryPage = (() => {
    const r = row('ga4', month)
    if (!r) return null
    const pages = (r.data as Ga4Month).eventPages.map((p) => ({ page: p.page, n: inquiriesOf(p) })).filter((p) => p.n > 0)
    pages.sort((a, b) => b.n - a.n)
    return pages[0] ?? null
  })()
  if (topInquiryPage) audiences.prospects.note = `Top inquiry page: ${topInquiryPage.page} (${topInquiryPage.n})`

  for (const s of (['gsc', 'ga4', 'bing'] as const)) {
    if (!connected.includes(s)) unavailable.add(`${SOURCE_LABEL[s]} isn't connected`)
    for (const u of row(s, month)?.unavailable ?? []) unavailable.add(`${SOURCE_LABEL[s]}: ${u.section.replace(/_/g, ' ')} couldn't be read`)
  }

  const headlines = AUDIENCE_KEYS.map((k) => audiences[k].headline).filter((h): h is ResultMetric => !!h)
  const measured = headlines.filter((h) => h.changePct != null)

  return {
    version: 1,
    month,
    launchMonth,
    baselineRange: baselineUsed
      ? { from: [...usedBaselineMonths].sort()[0], to: [...usedBaselineMonths].sort().pop()! }
      : null,
    audiences,
    ahead: measured.filter((h) => (h.changePct ?? 0) > AHEAD_THRESHOLD_PCT).length,
    measurable: measured.length,
    sources: [...usedSources],
    unavailable: [...unavailable],
  }
}

/**
 * Adds "AI answers that mention the firm" from the report's own AI check
 * (and the previous report's, for the change). Ratio metric, no baseline.
 */
export function withProbe(layer: ResultsLayer, probe: ProbeResult[] | null, priorProbe: ProbeResult[] | null): ResultsLayer {
  if (!probe?.length) return layer
  const mentioned = probe.filter((p) => p.mentioned).length
  const prior = priorProbe?.length ? priorProbe.filter((p) => p.mentioned).length : null
  const metric: ResultMetric = {
    id: 'ai_mentions',
    label: 'AI answers that mention the firm',
    format: 'ratio',
    value: mentioned,
    outOf: probe.length,
    prior,
    baselineAvg: null,
    changePct: null,
    series: [{ month: layer.month, value: mentioned }],
    source: 'AI check',
  }
  const ai = layer.audiences.ai
  return { ...layer, audiences: { ...layer.audiences, ai: { ...ai, metrics: [...ai.metrics, metric] } } }
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}
function roundOrNull(n: number | null): number | null {
  return n == null ? null : round(n)
}
function withDetail(d: string | undefined): { detail?: string } {
  return d ? { detail: d } : {}
}

const fmt = (m: ResultMetric, v: number | null): string => {
  if (v == null) return 'n/a'
  if (m.format === 'percent') return `${v.toFixed(1)}%`
  if (m.format === 'position') return v.toFixed(1)
  if (m.format === 'ratio') return `${v} of ${m.outOf ?? '?'}`
  return Math.round(v).toLocaleString('en-US')
}

/** The layer as plain prompt lines for the narrative (figures only, no guesses). */
export function summarizeResultsForPrompt(layer: ResultsLayer, labels: Record<AudienceKey, string>): string {
  const lines: string[] = [
    `Report month: ${monthName(layer.month)} ${layer.month.slice(0, 4)}. Site launched: ${layer.launchMonth}.`,
    layer.baselineRange
      ? `Baseline = monthly average of the old site, ${layer.baselineRange.from} to ${layer.baselineRange.to}.`
      : 'No baseline: there is no before-launch data to compare with.',
  ]
  for (const key of AUDIENCE_KEYS) {
    const a = layer.audiences[key]
    if (!a.metrics.length) continue
    lines.push(`${labels[key]}:`)
    for (const m of a.metrics) {
      const parts = [`${m.label}: ${fmt(m, m.value)}`, `previous month ${fmt(m, m.prior)}`]
      parts.push(m.baselineAvg == null ? 'no baseline' : `baseline ${fmt(m, m.baselineAvg)}`)
      if (m.changePct != null) parts.push(`${m.changePct > 0 ? '+' : ''}${m.changePct}% vs baseline${m.lowerIsBetter ? ' (improvement)' : ''}`)
      lines.push(`- ${parts.join('; ')}${m.detail ? ` [${m.detail}]` : ''}`)
    }
    if (a.note) lines.push(`- ${a.note}`)
  }
  if (layer.unavailable.length) lines.push(`Not measured: ${layer.unavailable.join('; ')}.`)
  return lines.join('\n')
}
