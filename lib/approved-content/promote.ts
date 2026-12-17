import { createServerClient } from '@/lib/supabase/server'
import { DRAFT_BRANCH, FileNotFoundError, MAIN_BRANCH, readFile } from '@/lib/github/repo-files'
import { splitFile } from '@/lib/editor/frontmatter'
import type { SessionSchema } from '@/types/session-schema'
import { neutralizeArticle, suggestLocks } from './ai'
import { findLeaks, leakTerms } from './leak-check'
import { ArticleConflictError, createArticle } from './store'

export interface PromoteCandidate {
  resourceIdeaId: string
  sessionId: string
  firmName: string
  title: string
  slug: string | null
  contentType: string
  updatedAt: string
  batchId: string | null
  batchTitle: string | null
  promotedArticleId: string | null
}

const MAX_CANDIDATES = 500

// Finished client posts that could seed the library, newest first. Copies that
// were themselves written from an approved article are left out.
export async function listPromoteCandidates(args: {
  allowedSessionIds: string[] | null
  sessionId?: string | null
  batchId?: string | null
  from?: string | null
  to?: string | null
  q?: string | null
}): Promise<PromoteCandidate[]> {
  const supabase = createServerClient()
  let batchIdeaIds: string[] | null = null
  if (args.batchId) {
    const { data: t } = await supabase
      .from('blog_batch_targets')
      .select('resource_idea_id')
      .eq('batch_id', args.batchId)
      .not('resource_idea_id', 'is', null)
    batchIdeaIds = (t ?? []).map((r) => r.resource_idea_id as string)
    if (!batchIdeaIds.length) return []
  }

  let q = supabase
    .from('resource_ideas')
    .select('id, session_id, title, slug, content_type, updated_at')
    .eq('draft_status', 'complete')
    .not('draft_path', 'is', null)
    .is('approved_article_id', null)
    .order('updated_at', { ascending: false })
    .limit(MAX_CANDIDATES)
  if (args.allowedSessionIds !== null) {
    if (!args.allowedSessionIds.length) return []
    q = q.in('session_id', args.allowedSessionIds)
  }
  if (args.sessionId) q = q.eq('session_id', args.sessionId)
  if (batchIdeaIds) q = q.in('id', batchIdeaIds)
  if (args.from) q = q.gte('updated_at', args.from)
  if (args.to) q = q.lte('updated_at', `${args.to}T23:59:59Z`)
  if (args.q) q = q.ilike('title', `%${args.q.replace(/[%_]/g, '')}%`)
  const { data: ideas, error } = await q
  if (error) throw new Error(`Could not load posts: ${error.message}`)
  const rows = ideas ?? []
  if (!rows.length) return []

  const ids = rows.map((r) => r.id)
  const sessionIds = [...new Set(rows.map((r) => r.session_id))]
  const [{ data: targets }, { data: sessions }, { data: promoted }] = await Promise.all([
    supabase.from('blog_batch_targets').select('resource_idea_id, batch_id').in('resource_idea_id', ids),
    supabase.from('sessions').select('id, schema_data, website_url').in('id', sessionIds),
    supabase
      .from('approved_articles')
      .select('id, source_ref')
      .eq('source', 'promoted')
      .neq('status', 'retired')
      .in('source_ref->>resourceIdeaId', ids),
  ])
  const batchByIdea = new Map((targets ?? []).map((t) => [t.resource_idea_id as string, t.batch_id]))
  const batchIds = [...new Set([...batchByIdea.values()])]
  const { data: batches } = batchIds.length
    ? await supabase.from('blog_batches').select('id, title').in('id', batchIds)
    : { data: [] }
  const batchTitle = new Map((batches ?? []).map((b) => [b.id, b.title]))
  const firm = new Map(
    (sessions ?? []).map((s) => [s.id, ((s.schema_data ?? {}) as SessionSchema).business?.name?.trim() || s.website_url]),
  )
  const promotedByIdea = new Map<string, string>()
  for (const a of promoted ?? []) {
    const ref = a.source_ref as { resourceIdeaId?: string } | null
    if (ref?.resourceIdeaId) promotedByIdea.set(ref.resourceIdeaId, a.id)
  }

  return rows.map((r) => {
    const batchId = batchByIdea.get(r.id) ?? null
    return {
      resourceIdeaId: r.id,
      sessionId: r.session_id,
      firmName: firm.get(r.session_id) ?? 'Unknown client',
      title: r.title,
      slug: r.slug,
      contentType: r.content_type,
      updatedAt: r.updated_at,
      batchId,
      batchTitle: batchId ? batchTitle.get(batchId) ?? null : null,
      promotedArticleId: promotedByIdea.get(r.id) ?? null,
    }
  })
}

// Images belong to the client's site; the library article is text only.
function stripImages(md: string): string {
  return md.replace(/^\s*!\[[^\]]*\]\([^)]*\)\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
}

export class PromoteError extends Error {}

// One client post → a neutral draft in the library: read the post from the
// repo (live first, else draft), neutralize it, check what client detail is
// left, suggest locks. A draft with leaks can't be submitted for review until
// they are edited out (the status route enforces it).
export async function promotePost(resourceIdeaId: string, actor: string): Promise<{ articleId: string; leaks: number }> {
  const supabase = createServerClient()
  const { data: idea } = await supabase
    .from('resource_ideas')
    .select('id, session_id, content_job_id, title, draft_path, draft_status, approved_article_id')
    .eq('id', resourceIdeaId)
    .maybeSingle()
  if (!idea || idea.draft_status !== 'complete' || !idea.draft_path) throw new PromoteError('That post has no finished draft to promote')
  if (idea.approved_article_id) throw new PromoteError('That post was written from Approved content already')

  const [{ data: job }, { data: session }, { data: target }] = await Promise.all([
    supabase.from('content_jobs').select('github_repo').eq('id', idea.content_job_id).maybeSingle(),
    supabase.from('sessions').select('schema_data, website_url').eq('id', idea.session_id).maybeSingle(),
    supabase.from('blog_batch_targets').select('batch_id').eq('resource_idea_id', idea.id).maybeSingle(),
  ])
  if (!job?.github_repo || !session) throw new PromoteError('The client site for that post is not available')

  let raw: string
  try {
    raw = (await readFile(job.github_repo, idea.draft_path, MAIN_BRANCH)).content
  } catch (err) {
    if (!(err instanceof FileNotFoundError)) throw err
    try {
      raw = (await readFile(job.github_repo, idea.draft_path, DRAFT_BRANCH)).content
    } catch (inner) {
      if (inner instanceof FileNotFoundError) throw new PromoteError('The post file is no longer in the client repo')
      throw inner
    }
  }
  const { frontmatter, body } = splitFile(raw)
  const title = frontmatter?.fields.title?.replace(/^["']|["']$/g, '').trim() || idea.title
  const schema = (session.schema_data ?? {}) as SessionSchema
  const terms = leakTerms(schema, session.website_url)

  const neutral = await neutralizeArticle(
    { title, body: stripImages(body), clientDetails: terms.map((t) => t.term) },
    { createdBy: actor, sessionId: idea.session_id },
  )
  if (!neutral) throw new PromoteError('The AI could not produce a neutral version of that post. Try again.')

  const leaks = findLeaks(`${neutral.title}\n${neutral.summary}\n${neutral.body}`, terms)
  const locks = await suggestLocks(neutral.body, { createdBy: actor })
  try {
    const articleId = await createArticle({
      title: neutral.title,
      body: neutral.body,
      summary: neutral.summary || null,
      source: 'promoted',
      sourceRef: { sessionId: idea.session_id, resourceIdeaId: idea.id, path: idea.draft_path, batchId: target?.batch_id ?? null },
      suggestedLocks: locks,
      leakMatches: leaks,
      actor,
    })
    return { articleId, leaks: leaks.length }
  } catch (err) {
    if (err instanceof ArticleConflictError) throw new PromoteError(err.message)
    throw err
  }
}
