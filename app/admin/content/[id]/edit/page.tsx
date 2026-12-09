import { notFound, redirect } from 'next/navigation'
import { createServerClient } from '@/lib/supabase/server'
import { canPublish, getAccessibleSessionIds, getCurrentUser, getSiteOwnerSessionId, hasCapability, isSiteOwner } from '@/lib/auth/access'
import EditorShell from '@/components/editor/EditorShell'
import { readDraftLayoutPresets, readDraftTemplateVersion } from '@/lib/design/capabilities-read'
import { hasDeployedPackage } from '@/lib/content/package-assembler'
import type { SessionSchema } from '@/types/session-schema'
import { UUID_RE } from '@/lib/validation/uuid'

export default async function EditPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ path?: string }>
}) {
  const { id } = await params
  if (!UUID_RE.test(id)) notFound()

  // A Site Owner may only reach their own site's editor — bounce any other URL.
  // (The /api/edit routes also 403 cross-site; this guard keeps the shell — which
  // fetches the target firm's name/URL below — from rendering another site at all,
  // and sends an owner with no assignment yet to their "no site" home.)
  const user = await getCurrentUser()
  if (!user) notFound()
  const viewerIsOwner = isSiteOwner(user)
  if (viewerIsOwner) {
    const ownedSessionId = await getSiteOwnerSessionId(user)
    if (ownedSessionId !== id) {
      redirect(ownedSessionId ? `/admin/content/${ownedSessionId}/edit` : '/admin/home')
    }
  } else if (!user.isAdmin) {
    // Managers/editors may only open the editor for sessions assigned to them
    // (the /api/edit routes 403 otherwise; don't render another firm's shell).
    const accessible = await getAccessibleSessionIds(user)
    if (accessible !== null && !accessible.includes(id)) notFound()
  }

  // Optional deep-link to a specific file (Batch Content "Open draft"). The file
  // API validates/normalizes the path server-side; we only sanity-check it
  // points at a content file before forwarding it to the editor.
  const { path } = await searchParams
  const initialPath = typeof path === 'string' && path.startsWith('content/') ? path : undefined

  const supabase = createServerClient()
  const [{ data: job }, { data: session }] = await Promise.all([
    supabase
      .from('content_jobs')
      .select('id, session_id, phase, github_repo')
      .eq('session_id', id)
      .single(),
    supabase
      .from('sessions')
      .select('website_url, schema_data')
      .eq('id', id)
      .single(),
  ])

  if (!job) notFound()
  if (job.phase < 6 || !job.github_repo) {
    redirect(`/admin/content/${id}`)
  }

  const schema = (session?.schema_data ?? null) as SessionSchema | null
  const firmName = schema?.business?.name?.trim() || session?.website_url || 'Untitled client'
  const websiteUrl = session?.website_url ?? ''

  // The DRAFT template's version filters the section layout picker to layouts
  // this site's next build renders. Unreadable (no draft branch yet, GitHub
  // hiccup) ⇒ null ⇒ the picker offers baseline layouts only; never blocks the
  // editor from opening.
  // The draft design.json layout presets (template 2026.09.9) let the outline
  // say which sections follow one; unreadable ⇒ null ⇒ no hint.
  // A linked, template-seeded repo holds none of the generated pages until a
  // package is pushed (Assemble / Publish site live). Without this warning the
  // editor shows the template's pages and reads as "the pages never generated".
  // Unreadable ⇒ assume deployed: the warning must never block a working site.
  const [templateVersion, sitePresets, deployed] = await Promise.all([
    readDraftTemplateVersion(job.github_repo),
    readDraftLayoutPresets(job.github_repo),
    hasDeployedPackage(job.github_repo).catch((err: unknown) => {
      console.warn(`[editor] Could not check deploy state for ${job.github_repo}:`, err)
      return true
    }),
  ])

  let undeployed: { jobId: string; approvedPages: number; canPush: boolean } | null = null
  if (!deployed) {
    const { count } = await supabase
      .from('generated_pages')
      .select('id', { count: 'exact', head: true })
      .eq('content_job_id', job.id)
      .not('admin_approved_content', 'is', null)
    undeployed = {
      jobId: job.id,
      approvedPages: count ?? 0,
      // POST /package is gated by requireContentJobAccess (admin or manager).
      canPush: user.isAdmin || hasCapability(user, 'manager'),
    }
  }

  return (
    <EditorShell
      sessionId={id}
      firmName={firmName}
      websiteUrl={websiteUrl}
      initialPath={initialPath}
      viewerIsOwner={viewerIsOwner}
      viewerIsAdmin={user.isAdmin}
      viewerCanPublish={canPublish(user)}
      templateVersion={templateVersion}
      sitePresets={sitePresets}
      undeployed={undeployed}
    />
  )
}
