import { after, NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { createServerClient } from '@/lib/supabase/server'
import { isCronBearer } from '@/lib/auth/cron-bearer'
import { isUuid } from '@/lib/design/input-validation'
import { loadReportForUser, type VisibilityReportRow } from '@/lib/visibility/access'
import { runVisibilityJob } from '@/lib/visibility/worker'
import { MAX_REPORT_RUN_ATTEMPTS as MAX_ATTEMPTS } from '@/lib/visibility/types'

export const runtime = 'nodejs'
export const maxDuration = 600


// POST /api/visibility-reports/[id]/run — run a queued (or failed) report in
// the background. The claim is atomic so a double-click can't start two runs.
// Dual path: staff with access to the client, or the monthly cron's bearer
// (auto-drafted reports).
async function loadReport(req: Request, id: string): Promise<{ report: VisibilityReportRow } | NextResponse> {
  if (!isCronBearer(req)) return loadReportForUser(id)
  if (!isUuid(id)) return NextResponse.json({ error: 'Report not found' }, { status: 404 })
  const { data: report, error } = await createServerClient().from('visibility_reports').select('*').eq('id', id).maybeSingle()
  if (error) return internalError('visibility-reports:run-load', error)
  if (!report) return NextResponse.json({ error: 'Report not found' }, { status: 404 })
  return { report }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const loaded = await loadReport(req, id)
  if (loaded instanceof NextResponse) return loaded
  if (loaded.report.attempts >= MAX_ATTEMPTS) {
    return NextResponse.json({ error: 'This report has failed too many times. Start a new one.' }, { status: 409 })
  }

  const { data: claimed, error } = await createServerClient()
    .from('visibility_reports')
    .update({
      status: 'running',
      status_detail: 'Starting…',
      error: null,
      attempts: loaded.report.attempts + 1,
      started_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .in('status', ['queued', 'error'])
    .select('id')
  if (error) return internalError('visibility-reports:run', error)
  if (!claimed?.length) return NextResponse.json({ status: 'skipped' })

  after(async () => {
    try {
      await runVisibilityJob(id)
    } catch (err) {
      console.error('[visibility] worker crashed:', err)
    }
  })
  return NextResponse.json({ status: 'started' })
}
