import { NextResponse } from 'next/server'
import { normalizeDomain } from '@/lib/audit/index'
import { requireCronBearer } from '@/lib/auth/cron-bearer'
import { AUTO_DRAFT_FROM_DAY, draftDecision, rescueRun, type ExistingReport } from '@/lib/site-data/auto-draft'
import { lastCompleteMonth } from '@/lib/site-data/monthly'
import { monthlyKeys } from '@/lib/site-data/store'
import { triggerInternal } from '@/lib/site-data/trigger'
import type { SiteDataSource } from '@/lib/site-data/types'
import { createServerClient } from '@/lib/supabase/server'
import { isLiveHost } from '@/lib/visibility/live-host'

export const runtime = 'nodejs'
export const maxDuration = 120

// Daily: (1) fan out a monthly capture per connected client (self-healing
// backfill, then one new month a month); (2) from the 5th, auto-draft last
// month's Visibility Report once its data is in.
export async function GET(req: Request) {
  const denied = requireCronBearer(req)
  if (denied) return denied

  const supabase = createServerClient()
  const { data: conns, error } = await supabase
    .from('site_data_connections')
    .select('session_id, gsc_status, ga4_status, bing_status, launch_date')
    .or('gsc_status.eq.ok,ga4_status.eq.ok,bing_status.eq.ok')
  if (error) {
    console.error('[cron/site-data-monthly] load connections failed:', error.message)
    return NextResponse.json({ error: 'Could not load connections' }, { status: 500 })
  }

  let captures = 0
  for (const c of conns ?? []) {
    if (await triggerInternal(`/api/sessions/${c.session_id}/site-data/monthly`)) captures++
  }

  const now = new Date()
  const drafted: string[] = []
  const rescued: string[] = []
  if (now.getUTCDate() >= AUTO_DRAFT_FROM_DAY) {
    const month = lastCompleteMonth(now)
    for (const c of conns ?? []) {
      if (!c.launch_date) continue
      try {
        const { data: sess } = await supabase.from('sessions').select('live_site_url').eq('id', c.session_id).maybeSingle()
        const { data: existingRows } = await supabase
          .from('visibility_reports')
          .select('id, status, attempts, created_at')
          .eq('session_id', c.session_id)
          .eq('period_month', `${month}-01`)
          .order('created_at', { ascending: false })
          .limit(1)
        const existing = (existingRows ?? []) as ExistingReport[]
        if (existing[0]) {
          // A run that never started or failed with attempts left: kick it again.
          if (rescueRun(existing[0], now)) {
            if (await triggerInternal(`/api/visibility-reports/${existing[0].id}/run`)) rescued.push(c.session_id)
            else console.error(`[cron/site-data-monthly] re-run trigger failed for report ${existing[0].id}`)
          }
          continue
        }
        const connected = (['gsc', 'ga4', 'bing'] as SiteDataSource[]).filter((s) => c[`${s}_status`] === 'ok')
        const decision = draftDecision(
          { sessionId: c.session_id, launchDate: c.launch_date, connected, liveSiteUrl: sess?.live_site_url ?? null },
          month,
          await monthlyKeys(c.session_id)
        )
        if (!decision.draft) continue
        const url = sess!.live_site_url!
        const { data: row, error: insErr } = await supabase
          .from('visibility_reports')
          .insert({ session_id: c.session_id, url, domain: normalizeDomain(url), is_live_domain: isLiveHost(url), period_month: `${month}-01`, auto_draft: true })
          .select('id')
          .single()
        // 23505: an overlapping invocation already drafted this month.
        if (insErr?.code === '23505') continue
        if (insErr || !row) throw new Error(insErr?.message ?? 'insert failed')
        drafted.push(c.session_id)
        // If this fails the row stays queued; tomorrow's run re-triggers it (rescueRun).
        if (!(await triggerInternal(`/api/visibility-reports/${row.id}/run`))) {
          console.error(`[cron/site-data-monthly] run trigger failed for report ${row.id}; will retry tomorrow`)
        }
      } catch (err) {
        console.error(`[cron/site-data-monthly] auto-draft failed for ${c.session_id}:`, err instanceof Error ? err.message : err)
      }
    }
  }

  return NextResponse.json({ clients: conns?.length ?? 0, captures, drafted: drafted.length, rescued: rescued.length })
}
