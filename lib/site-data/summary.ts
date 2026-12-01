// Headline numbers from stored baselines for the Measurement page. The raw
// snapshot jsonb never goes to the browser wholesale. Client-safe (pure).
import type { BingBaseline, Ga4Baseline, GscBaseline, SiteDataSource, UnavailableSection } from './types'

export interface BaselineSummary {
  source: SiteDataSource
  capturedAt: string
  window: { start: string; end: string }
  headline: Array<{ label: string; value: string }>
  topPages: Array<{ page: string; value: string }>
  unavailable: UnavailableSection[]
}

const n = (v: number) => Math.round(v).toLocaleString('en-US')
const nOrNa = (v: number | undefined) => (typeof v === 'number' ? n(v) : 'n/a')

function last12(daily: Array<{ date: string; clicks: number; impressions: number }>, end: string) {
  const cutoff = new Date(`${end}T00:00:00Z`)
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1)
  const c = cutoff.toISOString().slice(0, 10)
  return daily.filter((d) => d.date > c).reduce((s, d) => ({ clicks: s.clicks + d.clicks, impressions: s.impressions + d.impressions }), { clicks: 0, impressions: 0 })
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

export function summarizeBaseline(row: {
  source: SiteDataSource
  data: unknown
  unavailable: unknown
  created_at: string
  period_start: string
  period_end: string
}): BaselineSummary {
  const unavailable = Array.isArray(row.unavailable) ? (row.unavailable as UnavailableSection[]) : []
  const base = { source: row.source, capturedAt: row.created_at, window: { start: row.period_start, end: row.period_end }, unavailable }

  if (row.source === 'gsc') {
    const d = row.data as GscBaseline
    const y = last12(d.daily ?? [], row.period_end)
    const byPage = new Map<string, number>()
    for (const m of d.months ?? []) for (const p of m.pages) byPage.set(p.page, (byPage.get(p.page) ?? 0) + p.clicks)
    return {
      ...base,
      headline: [
        { label: 'Search clicks (12 mo)', value: n(y.clicks) },
        { label: 'Impressions (12 mo)', value: n(y.impressions) },
        { label: 'Clicks (16 mo)', value: nOrNa(d.totals?.clicks) },
        ...(d.brand ? [{ label: 'Brand-query clicks (16 mo)', value: n(d.brand.clicks) }] : []),
      ],
      topPages: [...byPage.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([page, c]) => ({ page: pathOf(page), value: `${n(c)} clicks` })),
    }
  }
  if (row.source === 'ga4') {
    const d = row.data as Ga4Baseline
    const sessions = (d.monthly ?? []).reduce((s, m) => s + m.sessions, 0)
    const keyEvents = (d.monthly ?? []).reduce((s, m) => s + m.keyEvents, 0)
    const ai = (d.ai?.byMonth ?? []).reduce((s, m) => s + m.sessions, 0)
    return {
      ...base,
      headline: [
        { label: 'Sessions (13 mo)', value: n(sessions) },
        { label: 'Key events (13 mo)', value: n(keyEvents) },
        { label: 'AI-assistant sessions', value: n(ai) },
      ],
      topPages: (d.landingPages ?? []).slice(0, 5).map((p) => ({ page: p.page, value: `${n(p.sessions)} sessions` })),
    }
  }
  const d = row.data as BingBaseline
  return {
    ...base,
    headline: [
      { label: 'Bing clicks', value: nOrNa(d.totals?.clicks) },
      { label: 'Bing impressions', value: nOrNa(d.totals?.impressions) },
    ],
    topPages: (d.pages ?? []).slice(0, 5).map((p) => ({ page: pathOf(p.page), value: `${n(p.clicks)} clicks` })),
  }
}
