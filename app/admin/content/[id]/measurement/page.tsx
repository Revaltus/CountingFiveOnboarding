import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { createServerClient } from '@/lib/supabase/server'
import { getAccessibleSessionIds, getCurrentUser, hasOnboardingAccess } from '@/lib/auth/access'
import { loadMeasurement, measurementRepoState } from '@/lib/content/measurement-settings'
import MeasurementSetupEditor from '@/components/content/MeasurementSetupEditor'
import SiteDataPanel, { type SiteDataResponse } from '@/components/content/SiteDataPanel'
import { serviceAccountEmail } from '@/lib/site-data/google-auth'
import { coverageOf, getConnection, loadBaselines, monthlyKeys } from '@/lib/site-data/store'
import { summarizeBaseline } from '@/lib/site-data/summary'
import type { SessionSchema } from '@/types/session-schema'

function originOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(/^https?:\/\//.test(url) ? url : `https://${url}`).origin
  } catch {
    return null
  }
}

export default async function MeasurementSetupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params

  const user = await getCurrentUser()
  if (!user) redirect('/admin/login')
  // Same audience as the API gate (requireOnboardingSessionAccess): admins and
  // managers assigned to this client. Editors and Site Owners never see it.
  if (!hasOnboardingAccess(user)) notFound()
  if (!user.isAdmin) {
    const allowed = await getAccessibleSessionIds(user)
    if (!allowed?.includes(id)) notFound()
  }

  const supabase = createServerClient()
  const { data: session } = await supabase
    .from('sessions')
    .select('id, website_url, live_site_url, schema_data')
    .eq('id', id)
    .single()
  if (!session) notFound()

  const measurement = await loadMeasurement(id)
  // Content-ready clients (phase 6 + repo) live in the editor, so go back there.
  const backToEditor = measurement.published
  const [repoState, connection, baselines] = await Promise.all([
    measurementRepoState(measurement),
    getConnection(id),
    loadBaselines(id),
  ])
  const siteData: SiteDataResponse = {
    serviceAccountEmail: serviceAccountEmail(),
    connection,
    baselines: baselines.map(summarizeBaseline),
    months: coverageOf(await monthlyKeys(id)),
  }
  const firmName = (session.schema_data as SessionSchema | null)?.business?.name

  return (
    <main className="p-8 max-w-[900px] mx-auto">
      <div className="mb-8">
        <Link
          href={backToEditor ? `/admin/content/${id}/edit` : `/admin/content/${id}`}
          className="text-sm font-body text-text-muted hover:text-brand-cyan transition-colors"
        >
          &larr; Back to {backToEditor ? 'content editor' : 'content workflow'}
        </Link>
        <div className="mt-4">
          <h1 className="text-2xl font-heading font-bold text-brand-navy">Measurement setup</h1>
          <p className="text-text-secondary font-body text-sm mt-1">
            {firmName ?? session.website_url} · analytics, search consoles, social profiles and short links
          </p>
        </div>
      </div>

      <div className="mb-6">
        <SiteDataPanel sessionId={id} initial={siteData} />
      </div>

      <MeasurementSetupEditor
        sessionId={id}
        initialSettings={measurement.settings}
        initialChecklist={measurement.checklist}
        initialRepoState={repoState}
        siteOrigin={originOf(session.live_site_url ?? session.website_url)}
      />
    </main>
  )
}
