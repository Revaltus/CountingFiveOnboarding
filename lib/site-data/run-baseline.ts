// The baseline worker (runs in after()). Pulls each connected source that has
// no baseline yet; each source and section fails independently.
import { buildBingBaseline, buildGa4Baseline, buildGscBaseline } from './baseline'
import { bingCall } from './bing'
import { ga4ReportFn } from './ga4'
import { gscQueryFn } from './gsc'
import { loadSessionSiteInfo } from './check'
import { baselineSources, insertBaseline, updateConnection, type ConnectionRow } from './store'
import type { SiteDataSource } from './types'

/** Sources that are connected and still lack a baseline. */
export function pendingSources(row: ConnectionRow, existing: SiteDataSource[]): SiteDataSource[] {
  const out: SiteDataSource[] = []
  if (row.gsc_status === 'ok' && row.gsc_property && !existing.includes('gsc')) out.push('gsc')
  if (row.ga4_status === 'ok' && row.ga4_property_id && !existing.includes('ga4')) out.push('ga4')
  if (row.bing_status === 'ok' && row.bing_site_url && !existing.includes('bing')) out.push('bing')
  return out
}

export async function runBaseline(sessionId: string, row: ConnectionRow): Promise<void> {
  const failures: string[] = []
  const saved: string[] = []
  try {
    const todo = pendingSources(row, await baselineSources(sessionId))
    const info = await loadSessionSiteInfo(sessionId)
    const now = new Date()
    for (const source of todo) {
      await updateConnection(sessionId, { baseline_detail: `Pulling ${LABEL[source]}…` })
      try {
        const snap =
          source === 'gsc'
            ? await buildGscBaseline({ property: row.gsc_property!, query: gscQueryFn(row.gsc_property!), now, firmName: info.firmName, apexes: info.apexes })
            : source === 'ga4'
              ? await buildGa4Baseline({ propertyId: row.ga4_property_id!, report: ga4ReportFn(row.ga4_property_id!), now })
              : await buildBingBaseline({ siteUrl: row.bing_site_url!, call: bingCall })
        await insertBaseline(sessionId, source, snap)
        saved.push(LABEL[source])
      } catch (err) {
        console.error(`[site-data] baseline ${source} failed for ${sessionId}:`, err instanceof Error ? err.message : err)
        failures.push(LABEL[source])
      }
    }
    const now2 = new Date().toISOString()
    await updateConnection(sessionId, {
      baseline_status: failures.length ? 'error' : 'done',
      baseline_detail: failures.length
        ? `Failed: ${failures.join(', ')}${saved.length ? ` (saved: ${saved.join(', ')})` : ''}`
        : saved.length
          ? `Captured: ${saved.join(', ')}`
          : 'Nothing new to capture',
      ...(saved.length ? { baseline_captured_at: now2 } : {}),
      ...(failures.length ? {} : { baseline_attempts: 0 }),
    })
  } catch (err) {
    console.error(`[site-data] baseline run failed for ${sessionId}:`, err instanceof Error ? err.message : err)
    await updateConnection(sessionId, { baseline_status: 'error', baseline_detail: 'Baseline run failed' }).catch(() => undefined)
  }
}

const LABEL: Record<SiteDataSource, string> = { gsc: 'Search Console', ga4: 'Google Analytics', bing: 'Bing' }
