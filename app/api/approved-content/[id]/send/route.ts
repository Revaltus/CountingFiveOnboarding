import { after, NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { getAccessibleSessionIds, requireLibraryEditor } from '@/lib/auth/access'
import type { SendRequest } from '@/lib/approved-content/api-types'
import { logEvent } from '@/lib/approved-content/store'
import { runBlogBatch } from '@/lib/content/blog-batch-runner'
import { insertBatchTargets, resolveEligibility } from '@/lib/content/blog-batch-targets'
import { DEFAULT_INDUSTRY } from '@/lib/content/industries'
import { asJson } from '@/lib/supabase/json-typed'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'

export const runtime = 'nodejs'
// Must match BLOG_BATCH_ROUTE_MAX_DURATION_MS (the runner budgets against it).
export const maxDuration = 600

const MAX_CLIENTS = 50
// Approved articles reach clients as thought-leadership posts.
const CONTENT_TYPE = 'thought-leadership' as const

// POST { sessionIds, attribution } — send the approved version to clients.
// Creates a Batch Content batch pinned to that version; each client gets its
// own copy written in its voice, checked against the locks, and committed to
// its draft branch. Progress, retries and adding clients use the batch page.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  const { user } = auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: SendRequest
  try {
    body = (await req.json()) as SendRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const sessionIds = [...new Set((Array.isArray(body.sessionIds) ? body.sessionIds : []).filter(isUuid))]
  if (!sessionIds.length) return NextResponse.json({ error: 'Select at least one client' }, { status: 400 })
  if (sessionIds.length > MAX_CLIENTS) return NextResponse.json({ error: `Select ${MAX_CLIENTS} clients or fewer` }, { status: 400 })

  const allowed = await getAccessibleSessionIds(user)
  if (allowed !== null) {
    const allowedSet = new Set(allowed)
    if (sessionIds.some((s) => !allowedSet.has(s))) {
      return NextResponse.json({ error: 'Forbidden: one or more clients are not assigned to you' }, { status: 403 })
    }
  }

  const supabase = createServerClient()
  const { data: article } = await supabase
    .from('approved_articles')
    .select('status, approved_version')
    .eq('id', id)
    .maybeSingle()
  if (!article) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (article.status === 'retired' || !article.approved_version) {
    return NextResponse.json({ error: 'Only an approved article can be sent to clients' }, { status: 409 })
  }
  const version = article.approved_version
  const { data: v } = await supabase
    .from('approved_article_versions')
    .select('title, summary, author_name')
    .eq('article_id', id)
    .eq('version', version)
    .single()
  if (!v) return NextResponse.json({ error: 'The approved version is missing' }, { status: 409 })

  const { eligible, ineligible } = await resolveEligibility(supabase, sessionIds)
  if (!eligible.length) {
    return NextResponse.json({ error: 'None of the selected clients have a published, repo-linked site to draft into' }, { status: 400 })
  }

  // The summary and byline are the approved version's, never a later edit's.
  const attribution = body.attribution === true && !!v.author_name
  const { data: batch, error: batchErr } = await supabase
    .from('blog_batches')
    .insert({
      title: v.title,
      angle: null,
      target_keyword: null,
      secondary_keywords: asJson([]),
      rationale: v.summary,
      seed: null,
      created_by: user.id,
      status: 'generating',
      content_type: CONTENT_TYPE,
      industry: DEFAULT_INDUSTRY,
      approved_article_id: id,
      approved_version: version,
      approved_attribution: attribution,
    })
    .select('id')
    .single()
  if (batchErr || !batch) return internalError('approved-content:send', batchErr ?? 'no batch row', 'Could not start the send')

  const { error: targetsError } = await insertBatchTargets(
    supabase,
    batch.id,
    {
      title: v.title,
      angle: null,
      targetKeyword: null,
      secondaryKeywords: [],
      rationale: v.summary,
      contentType: CONTENT_TYPE,
      industry: DEFAULT_INDUSTRY,
      approved: { articleId: id, version, attribution },
    },
    [],
    eligible,
    ineligible,
  )
  if (targetsError) return NextResponse.json({ error: targetsError }, { status: 500 })

  await logEvent(supabase, {
    articleId: id,
    version,
    actor: user.id,
    action: 'sent',
    detail: { batchId: batch.id, clients: eligible.map((e) => e.sessionId), skipped: ineligible.map((e) => e.sessionId), attribution },
  })

  after(async () => {
    try {
      await runBlogBatch(batch.id)
    } catch (err) {
      console.error('[approved-content] send run failed:', err)
    }
  })

  return NextResponse.json({ batchId: batch.id, created: eligible.length, skipped: ineligible.length })
}
