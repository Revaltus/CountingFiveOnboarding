import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { requireCronBearer } from '@/lib/auth/cron-bearer'
import { releaseDuePosts } from '@/lib/content/scheduled-release-repo'
import { StaleShaError } from '@/lib/github/repo-files'
import { createServerClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const maxDuration = 300

// Daily: a post dated today becomes visible only when the site rebuilds, so
// stamp each due post in main's content/lastmod.json (the commit triggers the
// Vercel build). Idempotent: a post is released once per day.
export async function GET(req: Request) {
  const denied = requireCronBearer(req)
  if (denied) return denied

  try {
    const supabase = createServerClient()
    const { data: jobs, error } = await supabase
      .from('content_jobs')
      .select('session_id, github_repo')
      .not('github_repo', 'is', null)
      .gte('phase', 6)
    if (error) return internalError('cron/release-scheduled-posts:load-jobs', error, 'Could not load sites')

    const sessionIds = (jobs ?? []).map((j) => j.session_id)
    const { data: sessions, error: sessErr } = sessionIds.length
      ? await supabase.from('sessions').select('id, live_site_url').in('id', sessionIds)
      : { data: [], error: null }
    if (sessErr) console.warn('[cron/release-scheduled-posts] live_site_url lookup failed:', sessErr.message)
    const liveUrl = new Map((sessions ?? []).map((s) => [s.id, s.live_site_url]))

    const seen = new Set<string>()
    const released: { sessionId: string; paths: string[] }[] = []
    let sites = 0
    for (const job of jobs ?? []) {
      const repo = job.github_repo
      if (!repo || seen.has(repo)) continue
      seen.add(repo)
      sites++
      try {
        const res = await releaseDuePosts(repo, liveUrl.get(job.session_id) ?? null, new Date())
        if (res.released.length > 0) released.push({ sessionId: job.session_id, paths: res.released })
      } catch (err) {
        if (err instanceof StaleShaError) {
          console.warn(`[cron/release-scheduled-posts] lastmod changed under ${repo}; next run catches up`)
        } else {
          console.warn(`[cron/release-scheduled-posts] ${repo} failed:`, err instanceof Error ? err.message : err)
        }
      }
    }
    return NextResponse.json({ sites, released })
  } catch (err) {
    return internalError('cron/release-scheduled-posts', err, 'Release failed')
  }
}
