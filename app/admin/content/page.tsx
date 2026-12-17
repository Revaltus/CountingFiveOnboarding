import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createServerClient } from '@/lib/supabase/server'
import { getCurrentUser, getAccessibleSessionIds, getSiteOwnerSessionId, hasOnboardingAccess, isSiteOwner } from '@/lib/auth/access'
import ContentTable, { type ContentRow } from '@/components/admin/content/ContentTable'

export default async function ContentHubPage() {
  const supabase = createServerClient()

  // Managers see only their assigned clients; admins see all (allowed === null).
  const user = await getCurrentUser()
  if (!user) redirect('/admin/login')
  // A Site Owner never sees the content list — send them to their one editor.
  if (isSiteOwner(user)) {
    const ownedSessionId = await getSiteOwnerSessionId(user)
    redirect(ownedSessionId ? `/admin/content/${ownedSessionId}/edit` : '/admin/home')
  }
  // Editors reach Content but not the Onboarding surface (Batch, Dashboard).
  const canOnboard = hasOnboardingAccess(user)
  const allowed = await getAccessibleSessionIds(user)

  let sessionsQuery = supabase
    .from('sessions')
    // Only the firm name out of schema_data — the full JSONB blob is large.
    .select('id, website_url, firm_name:schema_data->business->>name, approved_at')
    .eq('status', 'approved')
    .order('approved_at', { ascending: false })
    .limit(100)
  if (allowed !== null) sessionsQuery = sessionsQuery.in('id', allowed)

  const { data: sessions } = await sessionsQuery

  // Get content job phases for sessions that have them
  const sessionIds = sessions?.map(s => s.id) ?? []
  const { data: contentJobs } = sessionIds.length > 0
    ? await supabase
        .from('content_jobs')
        .select('session_id, phase, status, github_repo')
        .in('session_id', sessionIds)
    : { data: [] }

  const jobBySession = new Map(
    (contentJobs ?? []).map(j => [j.session_id, j])
  )

  // Every Assemble/Publish run stores content-packages/{sessionId}/; a linked
  // repo without one only has the template seed — the generated pages were
  // never pushed. One listing instead of a GitHub call per row.
  const { data: packageDirs, error: packageDirsError } = await supabase.storage
    .from('session-assets')
    .list('content-packages', { limit: 1000 })
  if (packageDirsError) console.warn('[content-hub] Could not list content packages:', packageDirsError.message)
  const packagedSessions = packageDirsError ? null : new Set((packageDirs ?? []).map((d) => d.name))

  const rows: ContentRow[] = (sessions ?? []).map((session) => {
    const job = jobBySession.get(session.id)
    const firmName = typeof session.firm_name === 'string' && session.firm_name.trim()
      ? session.firm_name
      : null
    return {
      id: session.id,
      websiteUrl: session.website_url,
      firmName: firmName ?? null,
      approvedAt: session.approved_at,
      phase: job?.phase ?? null,
      canEditContent: (job?.phase ?? 0) >= 6 && !!job?.github_repo,
      pagesNotPushed:
        packagedSessions !== null && (job?.phase ?? 0) >= 6 && !!job?.github_repo && !packagedSessions.has(session.id),
    }
  })

  return (
    <main className="p-8">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-heading font-bold text-brand-navy">Clients</h1>
          <p className="text-text-secondary font-body text-sm mt-1">
            {sessions?.length ?? 0} approved session{sessions?.length !== 1 ? 's' : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canOnboard && (
            <Link
              href="/admin/blog-batch"
              className="rounded-pill bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 shadow-cyan-base transition-all hover:bg-brand-cyan-dark hover:-translate-y-px hover:shadow-cyan-glow"
            >
              Batch Content
            </Link>
          )}
          {canOnboard && (
            <Link
              href="/admin/content/promote"
              className="rounded-pill border border-brand-cyan text-brand-cyan-dark font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-brand-cyan/10"
            >
              Promote posts to Approved content
            </Link>
          )}
          <Link
            href={canOnboard ? '/admin/dashboard' : '/admin/home'}
            className="rounded-pill border border-border-default text-text-secondary font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-surface-subtle"
          >
            {canOnboard ? 'Back to Dashboard' : 'Back to Home'}
          </Link>
        </div>
      </div>

      {!sessions?.length ? (
        <div className="text-center py-16 text-text-muted font-body">
          No approved sessions yet. Approve a completed session to begin content generation.
        </div>
      ) : (
        <ContentTable rows={rows} canOnboard={canOnboard} />
      )}
    </main>
  )
}
