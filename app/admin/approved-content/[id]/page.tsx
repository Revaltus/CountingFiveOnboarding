import { notFound } from 'next/navigation'
import { getAccessibleSessionIds, hasCapability } from '@/lib/auth/access'
import { requirePageAccess } from '@/lib/auth/page-guards'
import { loadArticleDetail, scopeDetailForViewer } from '@/lib/approved-content/detail'
import { activeNiches } from '@/lib/content/active-niches'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'
import type { SessionSchema } from '@/types/session-schema'
import ArticleWorkspace from './ArticleWorkspace'
import type { SendClientOption } from './shared'

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<{ version?: string | string[] }>
}

export default async function ApprovedArticlePage({ params, searchParams }: PageProps) {
  const user = await requirePageAccess(['manager', 'content_reviewer'])
  const { id } = await params
  if (!isUuid(id)) notFound()

  const sp = await searchParams
  const rawVersion = Array.isArray(sp.version) ? sp.version[0] : sp.version
  const parsed = Number(rawVersion)
  const requestedVersion = rawVersion && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined

  const detail = await loadArticleDetail(id, requestedVersion ? { version: requestedVersion } : {})
  if (!detail) notFound()
  // A version that doesn't exist falls back to the current one.
  const viewVersion =
    requestedVersion && detail.versions.some((v) => v.version === requestedVersion) ? requestedVersion : detail.currentVersion
  const loaded = viewVersion === requestedVersion || !requestedVersion ? detail : await loadArticleDetail(id)
  if (!loaded) notFound()

  const canEdit = hasCapability(user, 'manager')
  // Reviewers without the manager capability see no client names or copies;
  // managers see only their own clients' copies.
  const article = scopeDetailForViewer(loaded, {
    isManager: canEdit,
    accessibleSessionIds: await getAccessibleSessionIds(user),
  })
  const canReview = hasCapability(user, 'content_reviewer')

  // Clients the article can be sent to: published, repo-linked sites
  // (phase >= 6) the user can access — the drafting pipeline's precondition.
  let clients: SendClientOption[] = []
  if (canEdit) {
    const supabase = createServerClient()
    const allowed = await getAccessibleSessionIds(user)
    const { data: jobs } = await supabase
      .from('content_jobs')
      .select('session_id, github_repo, phase')
      .not('github_repo', 'is', null)
      .gte('phase', 6)
    let sessionIds = [...new Set((jobs ?? []).map((j) => j.session_id))]
    if (allowed !== null) {
      const allowedSet = new Set(allowed)
      sessionIds = sessionIds.filter((sid) => allowedSet.has(sid))
    }
    const { data: sessions } = sessionIds.length
      ? await supabase
          .from('sessions')
          .select('id, website_url, schema_data, status')
          .in('id', sessionIds)
          .neq('status', 'archived')
      : { data: [] }
    clients = (sessions ?? [])
      .map((s) => {
        const schema = (s.schema_data ?? {}) as SessionSchema
        return {
          id: s.id,
          websiteUrl: s.website_url,
          firmName: schema.business?.name ?? null,
          niches: activeNiches(schema)
            .map((n) => (typeof n.name === 'string' ? n.name.trim() : ''))
            .filter(Boolean),
        }
      })
      .sort((a, b) => (a.firmName ?? a.websiteUrl).localeCompare(b.firmName ?? b.websiteUrl))
  }

  return (
    <ArticleWorkspace
      key={`${article.id}:${viewVersion === article.currentVersion ? 'current' : viewVersion}`}
      article={article}
      viewVersion={viewVersion}
      canEdit={canEdit}
      canReview={canReview}
      userId={user.id}
      clients={clients}
    />
  )
}
