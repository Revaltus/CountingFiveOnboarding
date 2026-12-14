import { after, NextResponse } from 'next/server'
import { resolveEditContext } from '../../_helpers'
import { createServerClient } from '@/lib/supabase/server'
import { internalError } from '@/lib/api/errors'
import { asJson } from '@/lib/supabase/json-typed'
import { generateResourceDraft } from '@/lib/content/resource-draft-generator'
import { CONTENT_TYPES, asContentType } from '@/lib/content/content-types'
import { RESERVE_MS } from '@/lib/content/generation-budget'
import {
  SourceArticleError,
  fetchSourceArticle,
  normalizeSourceUrl,
  sourceModeFor,
} from '@/lib/content/source-article'

export const runtime = 'nodejs'
// The detached draft (after()) shares this budget, like resources/ideas/[ideaId]/draft.
export const maxDuration = 600
const ROUTE_MAX_DURATION_MS = 600_000

interface RepublishBody {
  url?: unknown
  keepDate?: unknown
  contentType?: unknown
}

interface RepublishResponse {
  ideaId: string
  mode: 'own_site' | 'third_party'
  title: string
}

// "Republish from URL": fetch a blog post, create a resource idea carrying it as
// the source, and draft it in the background with the normal resource drafter.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const deadlineAt = Date.now() + ROUTE_MAX_DURATION_MS - RESERVE_MS
  const { id } = await params
  const ctx = await resolveEditContext(id)
  if (ctx instanceof NextResponse) return ctx
  // Writes generated content to the draft branch: manager-only, like drafting an idea.
  if (!ctx.user.isAdmin && !ctx.user.capabilities.includes('manager')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  let body: RepublishBody
  try {
    body = (await req.json()) as RepublishBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const url = normalizeSourceUrl(body?.url)
  if (!url) return NextResponse.json({ error: 'Enter a full web address (https://…)' }, { status: 400 })
  const contentType = asContentType(body.contentType)
  if (CONTENT_TYPES[contentType].requiresCaseData) {
    return NextResponse.json({ error: "A case study can't be republished from a URL" }, { status: 400 })
  }

  const supabase = createServerClient()
  const { data: existing } = await supabase
    .from('resource_ideas')
    .select('id')
    .eq('content_job_id', ctx.jobId)
    .eq('source_url', url)
    .neq('status', 'dismissed')
    .maybeSingle()
  if (existing) {
    return NextResponse.json(
      { error: 'This article is already in the list below — re-draft it there.', ideaId: existing.id },
      { status: 409 }
    )
  }

  const { data: session } = await supabase
    .from('sessions')
    .select('website_url')
    .eq('id', ctx.sessionId)
    .single()
  const mode = sourceModeFor(url, session?.website_url)

  let title: string
  let excerpt: string
  try {
    const article = await fetchSourceArticle(url)
    title = article.title
    excerpt = article.excerpt
  } catch (err) {
    if (err instanceof SourceArticleError) {
      return NextResponse.json({ error: err.message }, { status: 422 })
    }
    return internalError('republish:fetch', err, "Couldn't read that page")
  }

  const host = new URL(url).hostname.replace(/^www\./, '')
  const { data: idea, error: insertErr } = await supabase
    .from('resource_ideas')
    .insert({
      content_job_id: ctx.jobId,
      session_id: ctx.sessionId,
      title,
      angle:
        mode === 'own_site'
          ? "A refreshed version of the firm's earlier post"
          : `The firm's own take on a topic covered by ${host}`,
      rationale: excerpt || null,
      content_type: contentType,
      status: 'approved',
      source_url: url,
      source_mode: mode,
      keep_source_date: mode === 'own_site' && body.keepDate === true,
      // A third-party source is the one citation the draft may link to.
      external_links: asJson(mode === 'third_party' ? [{ url, title }] : []),
    })
    .select('id')
    .single()
  if (insertErr || !idea) {
    // The partial unique index closes the race the pre-check above can miss.
    if (insertErr?.code === '23505') {
      return NextResponse.json({ error: 'This article is already in the list below — re-draft it there.' }, { status: 409 })
    }
    return internalError('republish:insert', insertErr, "Couldn't save the article")
  }

  after(async () => {
    try {
      await generateResourceDraft(idea.id, { force: true, deadlineAt })
    } catch (err) {
      console.error('[republish] Draft trigger failed:', err)
    }
  })

  const res: RepublishResponse = { ideaId: idea.id, mode, title }
  return NextResponse.json(res)
}
