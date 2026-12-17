import { createServerClient } from '@/lib/supabase/server'
import type { Json } from '@/types/database'
import { loadLocks, type StoredLock } from './store'
import { isArticleStatus, isTagKind, type ArticleSource, type ArticleStatus, type LeakMatch, type TagKind } from './types'
import { needsReview } from './workflow'

export interface ArticleListItem {
  id: string
  title: string
  status: ArticleStatus
  source: ArticleSource
  authorName: string | null
  currentVersion: number
  approvedVersion: number | null
  reviewBy: string | null
  needsReview: boolean
  tags: Array<{ kind: TagKind; value: string }>
  updatedAt: string
  leakCount: number
}

export interface ArticleEvent {
  id: string
  version: number | null
  actor: string | null
  actorName: string | null
  action: string
  detail: Json
  sessionId: string | null
  createdAt: string
}

export interface ArticleDetail extends ArticleListItem {
  // summary and authorName are the VIEWED version's; approvedAuthorName is the
  // approved version's (what a "Contributed by" line would say).
  summary: string | null
  approvedAuthorName: string | null
  factsAsOf: string | null
  sourceRef: Json | null
  createdBy: string | null
  body: string
  versions: Array<{ version: number; title: string; createdBy: string | null; createdByName: string | null; createdAt: string }>
  locks: StoredLock[]
  leakMatches: LeakMatch[]
  events: ArticleEvent[]
  // Client copies, newest first, with the version each was written from.
  copies: Array<{
    resourceIdeaId: string
    sessionId: string
    firmName: string | null
    version: number
    slug: string | null
    draftStatus: string | null
    draftError: string | null
    check: Json | null
    batchId: string | null
    updatedAt: string
  }>
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

type ArticleRow = {
  id: string
  title: string
  status: string
  source: string
  author_name: string | null
  current_version: number
  approved_version: number | null
  review_by: string | null
  updated_at: string
  leak_matches: Json
}

function toListItem(a: ArticleRow, tags: Array<{ kind: string; value: string }>): ArticleListItem {
  return {
    id: a.id,
    title: a.title,
    status: isArticleStatus(a.status) ? a.status : 'draft',
    source: (a.source as ArticleSource) ?? 'import',
    authorName: a.author_name,
    currentVersion: a.current_version,
    approvedVersion: a.approved_version,
    reviewBy: a.review_by,
    needsReview: needsReview(a.review_by, todayIso()),
    tags: tags.filter((t) => isTagKind(t.kind)).map((t) => ({ kind: t.kind as TagKind, value: t.value })),
    updatedAt: a.updated_at,
    leakCount: Array.isArray(a.leak_matches) ? a.leak_matches.length : 0,
  }
}

const LIST_COLUMNS =
  'id, title, status, source, author_name, current_version, approved_version, review_by, updated_at, leak_matches'

export async function listArticles(filter: {
  status?: ArticleStatus | 'needs_review' | null
  tag?: { kind: TagKind; value: string } | null
  q?: string | null
  approvedOnly?: boolean
}): Promise<ArticleListItem[]> {
  const supabase = createServerClient()
  let query = supabase.from('approved_articles').select(LIST_COLUMNS).order('updated_at', { ascending: false }).limit(500)
  if (filter.status === 'needs_review') query = query.lt('review_by', todayIso()).neq('status', 'retired')
  else if (filter.status) query = query.eq('status', filter.status)
  if (filter.approvedOnly) query = query.not('approved_version', 'is', null).neq('status', 'retired')
  if (filter.q) query = query.ilike('title', `%${filter.q.replace(/[%_]/g, '')}%`)
  const { data: rows, error } = await query
  if (error) throw new Error(`Could not load articles: ${error.message}`)
  const ids = (rows ?? []).map((r) => r.id)
  const { data: tags } = ids.length
    ? await supabase.from('approved_article_tags').select('article_id, kind, value').in('article_id', ids)
    : { data: [] }
  const byArticle = new Map<string, Array<{ kind: string; value: string }>>()
  for (const t of tags ?? []) byArticle.set(t.article_id, [...(byArticle.get(t.article_id) ?? []), t])
  let items = (rows ?? []).map((r) => toListItem(r, byArticle.get(r.id) ?? []))
  if (filter.tag) {
    const want = filter.tag
    items = items.filter((i) => i.tags.some((t) => t.kind === want.kind && t.value.toLowerCase() === want.value.toLowerCase()))
  }
  return items
}

async function namesFor(ids: Array<string | null>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))]
  if (!unique.length) return new Map()
  const supabase = createServerClient()
  const { data } = await supabase.from('admins').select('id, name, email').in('id', unique)
  return new Map((data ?? []).map((a) => [a.id, a.name || a.email || 'Unknown']))
}

export async function loadArticleDetail(id: string, opts: { version?: number } = {}): Promise<ArticleDetail | null> {
  const supabase = createServerClient()
  const { data: a } = await supabase
    .from('approved_articles')
    .select(`${LIST_COLUMNS}, summary, facts_as_of, source_ref, created_by`)
    .eq('id', id)
    .maybeSingle()
  if (!a) return null
  const version = opts.version ?? a.current_version

  const [tagsRes, versionsRes, bodyRes, eventsRes, copiesRes, locks] = await Promise.all([
    supabase.from('approved_article_tags').select('kind, value').eq('article_id', id),
    supabase
      .from('approved_article_versions')
      .select('version, title, created_by, created_at')
      .eq('article_id', id)
      .order('version', { ascending: false }),
    supabase
      .from('approved_article_versions')
      .select('version, body_md, summary, author_name')
      .eq('article_id', id)
      .in('version', [...new Set([version, a.approved_version ?? version])]),
    supabase
      .from('approved_article_events')
      .select('id, version, actor, action, detail, session_id, created_at')
      .eq('article_id', id)
      .order('created_at', { ascending: false })
      .limit(300),
    supabase
      .from('approved_article_targets')
      .select('resource_idea_id, session_id, version, slug, draft_status, draft_error, approved_check, batch_id, updated_at')
      .eq('article_id', id)
      .order('updated_at', { ascending: false })
      .limit(300),
    loadLocks(supabase, id, version),
  ])

  const copyRows = copiesRes.data ?? []
  const sessionIds = [...new Set(copyRows.map((c) => c.session_id).filter((x): x is string => !!x))]
  const { data: sessions } = sessionIds.length
    ? await supabase.from('sessions').select('id, schema_data, website_url').in('id', sessionIds)
    : { data: [] }
  const firmBySession = new Map(
    (sessions ?? []).map((s) => {
      const name = (s.schema_data as { business?: { name?: unknown } } | null)?.business?.name
      return [s.id, typeof name === 'string' && name.trim() ? name.trim() : s.website_url]
    }),
  )

  const versionRows = bodyRes.data ?? []
  const viewed = versionRows.find((r) => r.version === version)
  const approvedRow = a.approved_version !== null ? versionRows.find((r) => r.version === a.approved_version) : undefined
  const versions = versionsRes.data ?? []
  const events = eventsRes.data ?? []
  const names = await namesFor([...versions.map((v) => v.created_by), ...events.map((e) => e.actor)])

  return {
    ...toListItem(a, tagsRes.data ?? []),
    authorName: viewed ? viewed.author_name : a.author_name,
    summary: viewed ? viewed.summary : a.summary,
    approvedAuthorName: approvedRow?.author_name ?? null,
    factsAsOf: a.facts_as_of,
    sourceRef: a.source_ref,
    createdBy: a.created_by,
    body: viewed?.body_md ?? '',
    versions: versions.map((v) => ({
      version: v.version,
      title: v.title,
      createdBy: v.created_by,
      createdByName: v.created_by ? names.get(v.created_by) ?? null : null,
      createdAt: v.created_at,
    })),
    locks,
    leakMatches: Array.isArray(a.leak_matches) ? (a.leak_matches as unknown as LeakMatch[]) : [],
    events: events.map((e) => ({
      id: e.id,
      version: e.version,
      actor: e.actor,
      actorName: e.actor ? names.get(e.actor) ?? null : null,
      action: e.action,
      detail: e.detail,
      sessionId: e.session_id,
      createdAt: e.created_at,
    })),
    copies: copyRows
      .filter((c) => c.resource_idea_id && c.session_id && c.version !== null)
      .map((c) => ({
        resourceIdeaId: c.resource_idea_id as string,
        sessionId: c.session_id as string,
        firmName: firmBySession.get(c.session_id as string) ?? null,
        version: c.version as number,
        slug: c.slug,
        draftStatus: c.draft_status,
        draftError: c.draft_error,
        check: c.approved_check,
        batchId: c.batch_id,
        updatedAt: c.updated_at ?? '',
      })),
  }
}

// What a viewer may see of an article's client side. Managers see copies and
// client-edit events only for clients they can access (admins: all); a
// reviewer without the manager capability (e.g. an outside expert) sees the
// article but no client names, copies or client text.
export function scopeDetailForViewer(
  detail: ArticleDetail,
  viewer: { isManager: boolean; accessibleSessionIds: string[] | null },
): ArticleDetail {
  const allowed = viewer.accessibleSessionIds === null ? null : new Set(viewer.accessibleSessionIds)
  const canSee = (sessionId: string | null) =>
    viewer.isManager && (allowed === null || (sessionId !== null && allowed.has(sessionId)))
  // A promoted article's source client shows in its source ref, its leak
  // matches and its created / leak-check events.
  const sourceSessionId = (detail.sourceRef as { sessionId?: unknown } | null)?.sessionId
  const seesSource = canSee(typeof sourceSessionId === 'string' ? sourceSessionId : null)
  const hideSource = detail.source === 'promoted' && !seesSource
  return {
    ...detail,
    sourceRef: hideSource ? null : detail.sourceRef,
    leakMatches: hideSource ? [] : detail.leakMatches,
    copies: detail.copies.filter((c) => canSee(c.sessionId)),
    events: detail.events.map((e) => {
      if (hideSource && (e.action === 'created' || e.action === 'leak_checked')) return { ...e, detail: {} }
      if (e.action === 'lock_override' && !canSee(e.sessionId)) return { ...e, sessionId: null, detail: {} }
      if (e.action === 'sent' && !viewer.isManager) return { ...e, detail: {} }
      return e
    }),
  }
}
