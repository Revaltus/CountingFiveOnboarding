// Monthly capture worker: fills every missing complete month for each connected
// source, oldest first (the months about to fall out of GSC's 16-month window
// go first), until the deadline. Idempotent and resumable: the daily cron calls
// it again and it picks up where it stopped.
import { fetchBingDaily } from './baseline'
import { bingCall } from './bing'
import { loadSessionSiteInfo } from './check'
import { ga4PropertyCreateTime, ga4ReportFn } from './ga4'
import { gscQueryFn } from './gsc'
import {
  buildBingMonth,
  buildGa4Month,
  buildGscMonth,
  ga4EarliestMonth,
  gscEarliestMonth,
  missingMonths,
  monthSpan,
  shiftMonth,
  wantedMonths,
} from './monthly'
import { claimMonthly, getConnection, insertMonthly, monthlyKeys, releaseMonthly, type ConnectionRow } from './store'
import type { BingBaseline, SiteDataSource } from './types'

export interface MonthlyTask {
  source: SiteDataSource
  month: string
}

/** First month wholly covered by Bing's daily series. */
export function bingEarliestMonth(daily: BingBaseline['daily']): string | null {
  if (!daily.length) return null
  const first = daily[0].date
  return first.endsWith('-01') ? first.slice(0, 7) : shiftMonth(first.slice(0, 7), 1)
}

/** Every missing (source, month), oldest month first. Pure. */
export function planMonthlyTasks(args: {
  row: Pick<ConnectionRow, 'gsc_status' | 'gsc_property' | 'ga4_status' | 'ga4_property_id' | 'bing_status' | 'bing_site_url' | 'launch_date'>
  now: Date
  have: ReadonlySet<string>
  ga4Earliest: string | null | undefined // undefined = GA4 skipped this run
  bingDaily: BingBaseline['daily'] | undefined // undefined = Bing skipped this run
}): MonthlyTask[] {
  const { row, now, have } = args
  const tasks: MonthlyTask[] = []
  const add = (source: SiteDataSource, earliest: string | null) => {
    const wanted = wantedMonths({ now, launchDate: row.launch_date, earliest })
    for (const month of missingMonths(wanted, have, source)) tasks.push({ source, month })
  }
  if (row.gsc_status === 'ok' && row.gsc_property) add('gsc', gscEarliestMonth(now))
  if (row.ga4_status === 'ok' && row.ga4_property_id && args.ga4Earliest !== undefined) add('ga4', args.ga4Earliest)
  if (row.bing_status === 'ok' && row.bing_site_url && args.bingDaily) {
    const earliest = bingEarliestMonth(args.bingDaily)
    if (earliest) add('bing', earliest)
  }
  const order: Record<SiteDataSource, number> = { gsc: 0, ga4: 1, bing: 2 }
  return tasks.sort((a, b) => a.month.localeCompare(b.month) || order[a.source] - order[b.source])
}

export interface MonthlyCaptureResult {
  status: 'busy' | 'done'
  captured: string[]
  failed: string[]
  remaining: number
}

export async function captureMissingMonths(sessionId: string, opts: { deadline: number; now?: Date }): Promise<MonthlyCaptureResult> {
  const now = opts.now ?? new Date()
  if (!(await claimMonthly(sessionId, now))) return { status: 'busy', captured: [], failed: [], remaining: 0 }
  const captured: string[] = []
  const failed: string[] = []
  let remaining = 0
  try {
    const row = await getConnection(sessionId)
    if (!row) return { status: 'done', captured, failed, remaining }
    const have = await monthlyKeys(sessionId)

    let ga4Earliest: string | null | undefined
    if (row.ga4_status === 'ok' && row.ga4_property_id) {
      try {
        ga4Earliest = ga4EarliestMonth(await ga4PropertyCreateTime(row.ga4_property_id))
      } catch (err) {
        failed.push('ga4: property lookup')
        console.error(`[site-data] monthly ga4 property lookup failed for ${sessionId}:`, err instanceof Error ? err.message : err)
      }
    }
    let bingDaily: BingBaseline['daily'] | undefined
    if (row.bing_status === 'ok' && row.bing_site_url) {
      try {
        bingDaily = await fetchBingDaily(row.bing_site_url, bingCall)
      } catch (err) {
        failed.push('bing: daily stats')
        console.error(`[site-data] monthly bing fetch failed for ${sessionId}:`, err instanceof Error ? err.message : err)
      }
    }

    const tasks = planMonthlyTasks({ row, now, have, ga4Earliest, bingDaily })
    if (!tasks.length) return { status: 'done', captured, failed, remaining }
    const info = await loadSessionSiteInfo(sessionId)
    const gsc = row.gsc_property ? gscQueryFn(row.gsc_property) : null
    const ga4 = row.ga4_property_id ? ga4ReportFn(row.ga4_property_id) : null

    let i = 0
    for (; i < tasks.length && Date.now() < opts.deadline; i++) {
      const { source, month } = tasks[i]
      const span = monthSpan(month)
      try {
        const snap =
          source === 'gsc'
            ? await buildGscMonth({ property: row.gsc_property!, query: gsc!, span, firmName: info.firmName, apexes: info.apexes })
            : source === 'ga4'
              ? await buildGa4Month({ propertyId: row.ga4_property_id!, report: ga4!, span })
              : buildBingMonth({ siteUrl: row.bing_site_url!, daily: bingDaily ?? [], span })
        if (!snap) continue
        await insertMonthly(sessionId, source, span, snap)
        captured.push(`${source}:${month}`)
      } catch (err) {
        failed.push(`${source}:${month}`)
        console.error(`[site-data] monthly ${source} ${month} failed for ${sessionId}:`, err instanceof Error ? err.message : err)
      }
    }
    remaining = tasks.length - i
    return { status: 'done', captured, failed, remaining }
  } finally {
    await releaseMonthly(sessionId).catch((err) =>
      console.error(`[site-data] monthly release failed for ${sessionId}:`, err instanceof Error ? err.message : err)
    )
  }
}
