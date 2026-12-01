// Loads what buildResultsLayer needs from the database (stored monthly rows
// only: a report run never calls Google or Bing). Server-only.
import { brandTerms } from '@/lib/site-data/baseline'
import { loadSessionSiteInfo } from '@/lib/site-data/check'
import { getConnection, loadMonthly } from '@/lib/site-data/store'
import type { SiteDataSource } from '@/lib/site-data/types'
import { createServerClient } from '@/lib/supabase/server'
import type { SessionSchema } from '@/types/session-schema'
import { buildResultsLayer } from './results'
import type { ResultsLayer } from './results-types'
import type { ProbeResult, VisibilityResult } from './types'

export type ResultsLoad = { layer: ResultsLayer } | { layer: null; reason: string }

export async function loadResultsLayer(sessionId: string, month: string, schema: SessionSchema): Promise<ResultsLoad> {
  const conn = await getConnection(sessionId)
  if (!conn?.launch_date) return { layer: null, reason: 'Set the launch date on the Measurement page to compare with the old site.' }
  if (month < conn.launch_date.slice(0, 7)) return { layer: null, reason: 'The report month is before the launch.' }
  const connected = (['gsc', 'ga4', 'bing'] as SiteDataSource[]).filter((s) => conn[`${s}_status`] === 'ok')
  if (!connected.length) return { layer: null, reason: 'No search or analytics account is connected.' }
  const [rows, info] = await Promise.all([loadMonthly(sessionId), loadSessionSiteInfo(sessionId)])
  return {
    layer: buildResultsLayer({
      month,
      launchDate: conn.launch_date,
      rows,
      connected,
      schema,
      brandTerms: brandTerms(info.firmName, info.apexes),
    }),
  }
}

/** The AI-check results of the previous month's published report, if any. */
export async function priorReportProbe(sessionId: string, month: string): Promise<ProbeResult[] | null> {
  const d = new Date(`${month}-01T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() - 1)
  const { data } = await createServerClient()
    .from('visibility_reports')
    .select('result')
    .eq('session_id', sessionId)
    .eq('period_month', d.toISOString().slice(0, 10))
    .eq('status', 'published')
    .order('published_at', { ascending: false })
    .limit(1)
  const result = data?.[0]?.result as unknown as VisibilityResult | null
  return result?.probe ?? null
}
