import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { createServerClient } from '@/lib/supabase/server'
import { requireContentJobAccess } from '@/lib/auth/access'
import { INDUSTRY_OPTIONS, isIndustry } from '@/lib/content/industries'
import { inferSessionIndustry } from '@/lib/content/infer-industry'
import type { SessionSchema } from '@/types/session-schema'
import { UUID_RE } from '@/lib/validation/uuid'
import { listArticles } from '@/lib/approved-content/detail'
import { libraryBatchForArticle } from '@/lib/approved-content/library-batch'

export const runtime = 'nodejs'

const MAX_SELECTIONS = 50
const MAX_LIBRARY_ROWS = 300

// GET — the bulk/library content an operator can include in this new site, and
// which items are already selected. Defaults the industry filter to the client's
// inferred vertical; `?industry=all` returns every vertical.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await requireContentJobAccess(id)
  if (ctx instanceof NextResponse) return ctx

  const supabase = createServerClient()

  const { data: session } = await supabase
    .from('sessions')
    .select('schema_data')
    .eq('id', ctx.sessionId)
    .single()
  const inferred = inferSessionIndustry((session?.schema_data ?? {}) as SessionSchema)

  const url = new URL(req.url)
  const industryParam = url.searchParams.get('industry')
  const showAll = industryParam === 'all'
  const industry = !showAll && industryParam && isIndustry(industryParam) ? industryParam : inferred

  let query = supabase
    .from('blog_batches')
    .select('id, title, angle, content_type, industry, created_at')
    .is('approved_article_id', null)
    .order('created_at', { ascending: false })
    .limit(MAX_LIBRARY_ROWS)
  if (!showAll) query = query.eq('industry', industry)
  const { data: batches, error } = await query
  if (error) {
    return internalError('library:load', error, 'Failed to load library content')
  }

  const { data: selections } = await supabase
    .from('content_job_library_selections')
    .select('batch_id')
    .eq('content_job_id', id)
  const selectedIds = (selections ?? []).map((s) => s.batch_id)

  // Approved content sits next to the old library. A selected approved article
  // is stored as a selection of its pinned batch, so map those back.
  let approved: ApprovedLibraryItem[] = []
  let selectedApprovedIds: string[] = []
  let pinnedBatchIds = new Set<string>()
  try {
    approved = (await listArticles({ approvedOnly: true })).map((a) => ({
      id: a.id,
      title: a.title,
      version: a.approvedVersion as number,
      tags: a.tags,
      needsReview: a.needsReview,
    }))
    if (selectedIds.length) {
      const { data: pinned } = await supabase
        .from('blog_batches')
        .select('id, approved_article_id')
        .in('id', selectedIds)
        .not('approved_article_id', 'is', null)
      // Only articles that can still be sent: a retired (or restored, not yet
      // re-approved) pick drops out here, so the next save deselects it
      // instead of keeping a selection the drafter will refuse.
      const sendable = new Set(approved.map((a) => a.id))
      selectedApprovedIds = [...new Set((pinned ?? []).map((b) => b.approved_article_id as string))].filter((a) => sendable.has(a))
      pinnedBatchIds = new Set((pinned ?? []).map((b) => b.id))
    }
  } catch (err) {
    console.warn('[library] approved content unavailable:', err)
  }

  return NextResponse.json({
    inferredIndustry: inferred,
    industry: showAll ? 'all' : industry,
    industries: INDUSTRY_OPTIONS,
    batches: batches ?? [],
    // Batches pinned to an approved article are reported as selectedApprovedIds.
    selectedBatchIds: selectedIds.filter((b) => !pinnedBatchIds.has(b)),
    approved,
    selectedApprovedIds,
  })
}

interface SaveBody {
  batchIds?: string[]
  approvedArticleIds?: string[]
}

interface ApprovedLibraryItem {
  id: string
  title: string
  version: number
  tags: Array<{ kind: string; value: string }>
  needsReview: boolean
}

// POST — record which library items to include (idempotent replace). The actual
// re-draft is deferred to Deliverables (phase 6), when the repo exists. Only
// 'pending' selections are reconciled here — once a selection has started
// drafting (phase 6) it is immutable to a late phase-4 edit.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await requireContentJobAccess(id)
  if (ctx instanceof NextResponse) return ctx

  let body: SaveBody
  try {
    body = (await req.json()) as SaveBody
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  const rawIds = Array.isArray(body.batchIds) ? body.batchIds : []
  const batchIds = [...new Set(rawIds.filter((v) => typeof v === 'string' && UUID_RE.test(v)))]
  if (batchIds.length > MAX_SELECTIONS) {
    return NextResponse.json({ error: `Select ${MAX_SELECTIONS} items or fewer` }, { status: 400 })
  }

  let approvedIds = [...new Set((Array.isArray(body.approvedArticleIds) ? body.approvedArticleIds : []).filter((v) => typeof v === 'string' && UUID_RE.test(v)))]
  if (batchIds.length + approvedIds.length > MAX_SELECTIONS) {
    return NextResponse.json({ error: `Select ${MAX_SELECTIONS} items or fewer` }, { status: 400 })
  }

  const supabase = createServerClient()

  // Validate the batches exist (a stale client could send deleted ids).
  let validIds: string[] = []
  if (batchIds.length) {
    // Plain library batches only: an approved article's batch is selected
    // through approvedArticleIds, which checks it is still sendable.
    const { data: found } = await supabase.from('blog_batches').select('id').in('id', batchIds).is('approved_article_id', null)
    validIds = (found ?? []).map((b) => b.id)
  }
  // An approved article already selected keeps its pinned batch (even if a newer
  // version was approved since); a new pick resolves to its approved version.
  if (approvedIds.length) {
    // Same rule as the list: only articles that are approved and not retired.
    const { data: live } = await supabase
      .from('approved_articles')
      .select('id')
      .in('id', approvedIds)
      .neq('status', 'retired')
      .not('approved_version', 'is', null)
    const sendable = new Set((live ?? []).map((a) => a.id))
    approvedIds = approvedIds.filter((a) => sendable.has(a))
  }
  if (approvedIds.length) {
    const { data: current } = await supabase
      .from('content_job_library_selections')
      .select('batch_id')
      .eq('content_job_id', id)
    const currentBatchIds = (current ?? []).map((r) => r.batch_id)
    const { data: pinned } = currentBatchIds.length
      ? await supabase
          .from('blog_batches')
          .select('id, approved_article_id')
          .in('id', currentBatchIds)
          .in('approved_article_id', approvedIds)
      : { data: [] }
    const kept = new Map<string, string>()
    for (const b of pinned ?? []) if (b.approved_article_id) kept.set(b.approved_article_id, b.id)
    for (const articleId of approvedIds) {
      const batchId = kept.get(articleId) ?? (await libraryBatchForArticle(supabase, articleId, ctx.user.id))
      if (batchId && !validIds.includes(batchId)) validIds.push(batchId)
    }
  }

  // Drop pending selections the operator deselected.
  const delQuery = supabase
    .from('content_job_library_selections')
    .delete()
    .eq('content_job_id', id)
    .eq('status', 'pending')
  const { error: delErr } = validIds.length
    ? await delQuery.not('batch_id', 'in', `(${validIds.join(',')})`)
    : await delQuery
  if (delErr) {
    return internalError('library:prune', delErr, 'Failed to save selections')
  }

  if (validIds.length) {
    const { error: upErr } = await supabase
      .from('content_job_library_selections')
      .upsert(
        validIds.map((batchId) => ({
          content_job_id: id,
          session_id: ctx.sessionId,
          batch_id: batchId,
          status: 'pending',
        })),
        { onConflict: 'content_job_id,batch_id', ignoreDuplicates: true }
      )
    if (upErr) {
      return internalError('library:upsert', upErr, 'Failed to save selections')
    }
  }

  // Record that the operator made an explicit inclusion choice (even "save none").
  // The phase 4 → 5 advance is gated on this, enforcing the review server-side.
  const { error: reviewErr } = await supabase
    .from('content_jobs')
    .update({ library_reviewed_at: new Date().toISOString() })
    .eq('id', id)
  if (reviewErr) {
    return internalError('library:stamp-review', reviewErr, 'Failed to save selections')
  }

  return NextResponse.json({ saved: validIds.length })
}
