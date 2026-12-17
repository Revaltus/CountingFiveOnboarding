import { createServerClient } from '@/lib/supabase/server'
import { asJson } from '@/lib/supabase/json-typed'
import type { SessionSchema } from '@/types/session-schema'
import type { Json } from '@/types/database'
import { carryLocks } from './lock-carry'
import { findLeaks, leakTerms } from './leak-check'
import { statusAfterEdit } from './workflow'
import type { ApprovedSource } from './prompt'
import {
  isArticleStatus,
  isLockKind,
  type ArticleLock,
  type ArticleSource,
  type ArticleStatus,
  type EventAction,
  type LeakMatch,
  type PromotedSourceRef,
  type TagKind,
} from './types'

type ServerClient = ReturnType<typeof createServerClient>

export class ArticleConflictError extends Error {}
export class ArticleNotFoundError extends Error {}

export interface StoredLock extends ArticleLock {
  id: string
  state: 'suggested' | 'confirmed'
}

export async function logEvent(
  supabase: ServerClient,
  e: { articleId: string; version: number | null; actor: string | null; action: EventAction; detail?: Record<string, unknown>; sessionId?: string | null },
): Promise<void> {
  const { error } = await supabase.from('approved_article_events').insert({
    article_id: e.articleId,
    version: e.version,
    actor: e.actor,
    action: e.action,
    session_id: e.sessionId ?? null,
    detail: asJson(e.detail ?? {}),
  })
  if (!error) return
  // Content changes feed the self-approval check, so losing one must fail the write.
  if (REQUIRED_ACTIONS.includes(e.action)) throw new Error(`Could not record the change: ${error.message}`)
  console.error(`[approved-content] event ${e.action} for ${e.articleId} not logged:`, error.message)
}

// 'retired' is the recall record loadApprovedSource relies on.
const REQUIRED_ACTIONS: EventAction[] = ['created', 'edited', 'locks_changed', 'retired']

export function toStoredLock(row: {
  id: string
  lock_type: string
  kind: string
  exact_text: string
  normalized_value: string | null
  context_anchor: string | null
  state: string
}): StoredLock {
  return {
    id: row.id,
    lockType: row.lock_type === 'section' ? 'section' : 'fact',
    kind: isLockKind(row.kind) ? row.kind : 'other',
    exactText: row.exact_text,
    normalizedValue: row.normalized_value,
    contextAnchor: row.context_anchor,
    state: row.state === 'confirmed' ? 'confirmed' : 'suggested',
  }
}

export async function loadLocks(
  supabase: ServerClient,
  articleId: string,
  version: number,
  opts: { confirmedOnly?: boolean } = {},
): Promise<StoredLock[]> {
  let q = supabase
    .from('approved_article_locks')
    .select('id, lock_type, kind, exact_text, normalized_value, context_anchor, state')
    .eq('article_id', articleId)
    .eq('version', version)
    .order('created_at', { ascending: true })
  if (opts.confirmedOnly) q = q.eq('state', 'confirmed')
  const { data, error } = await q
  if (error) throw new Error(`Could not load locks: ${error.message}`)
  return (data ?? []).map(toStoredLock)
}

async function insertLocks(
  supabase: ServerClient,
  articleId: string,
  version: number,
  locks: Array<ArticleLock & { state: 'suggested' | 'confirmed' }>,
  actor: string | null,
): Promise<void> {
  if (!locks.length) return
  const { error } = await supabase.from('approved_article_locks').insert(
    locks.map((l) => ({
      article_id: articleId,
      version,
      lock_type: l.lockType,
      kind: l.kind,
      exact_text: l.exactText,
      normalized_value: l.normalizedValue,
      context_anchor: l.contextAnchor,
      state: l.state,
      confirmed_by: l.state === 'confirmed' ? actor : null,
    })),
  )
  if (error) throw new Error(`Could not save locks: ${error.message}`)
}

// Client details left in a promoted article. Empty for any other source, or
// when the source client can't be loaded (then the check can't block).
export async function leakMatchesFor(
  supabase: ServerClient,
  source: ArticleSource,
  sourceRef: Json | null,
  text: string,
): Promise<LeakMatch[]> {
  if (source !== 'promoted') return []
  const ref = sourceRef as Partial<PromotedSourceRef> | null
  if (!ref?.sessionId) return []
  const { data: session, error } = await supabase
    .from('sessions')
    .select('schema_data, website_url')
    .eq('id', ref.sessionId)
    .maybeSingle()
  // A failed lookup must not read as "clean" (submit is gated on this).
  if (error) throw new Error(`Could not run the client-detail check: ${error.message}`)
  if (!session) return []
  return findLeaks(text, leakTerms((session.schema_data ?? {}) as SessionSchema, session.website_url))
}

export async function createArticle(args: {
  title: string
  body: string
  summary?: string | null
  authorName?: string | null
  factsAsOf?: string | null
  reviewBy?: string | null
  source: ArticleSource
  sourceRef?: PromotedSourceRef | null
  suggestedLocks: ArticleLock[]
  leakMatches?: LeakMatch[]
  actor: string
}): Promise<string> {
  const supabase = createServerClient()
  const { data: article, error } = await supabase
    .from('approved_articles')
    .insert({
      title: args.title,
      summary: args.summary ?? null,
      author_name: args.authorName ?? null,
      facts_as_of: args.factsAsOf ?? null,
      review_by: args.reviewBy ?? null,
      source: args.source,
      source_ref: args.sourceRef ? asJson(args.sourceRef) : null,
      leak_matches: asJson(args.leakMatches ?? []),
      created_by: args.actor,
    })
    .select('id')
    .single()
  if (error || !article) {
    if (error?.code === '23505') throw new ArticleConflictError('That post is already in Approved content.')
    throw new Error(`Could not create article: ${error?.message}`)
  }
  const { error: vErr } = await supabase.from('approved_article_versions').insert({
    article_id: article.id,
    version: 1,
    title: args.title,
    body_md: args.body,
    summary: args.summary ?? null,
    author_name: args.authorName ?? null,
    created_by: args.actor,
  })
  if (vErr) {
    await supabase.from('approved_articles').delete().eq('id', article.id)
    throw new Error(`Could not save article text: ${vErr.message}`)
  }
  await insertLocks(supabase, article.id, 1, args.suggestedLocks.map((l) => ({ ...l, state: 'suggested' as const })), args.actor)
  await logEvent(supabase, {
    articleId: article.id,
    version: 1,
    actor: args.actor,
    action: 'created',
    detail: {
      source: args.source,
      sourceRef: args.sourceRef ?? null,
      suggestedLocks: args.suggestedLocks.length,
      leaks: (args.leakMatches ?? []).length,
    },
  })
  return article.id
}

// Save edited text as a new version. The unique (article_id, version) key is
// the concurrency guard: two saves from the same base version can't both land.
// Locks whose value survives carry over (keeping their state); the rest are
// reported so the author re-confirms. The byline and summary are part of the
// version too: omitted, they carry over from the base version.
export async function saveNewVersion(args: {
  articleId: string
  baseVersion: number
  title: string
  body: string
  summary?: string | null
  authorName?: string | null
  actor: string
}): Promise<{ version: number; droppedLocks: string[]; status: ArticleStatus; leakMatches: LeakMatch[] }> {
  const supabase = createServerClient()
  const [{ data: article }, { data: base }] = await Promise.all([
    supabase
      .from('approved_articles')
      .select('id, current_version, status, source, source_ref, title, summary, author_name, leak_matches')
      .eq('id', args.articleId)
      .maybeSingle(),
    supabase
      .from('approved_article_versions')
      .select('summary, author_name')
      .eq('article_id', args.articleId)
      .eq('version', args.baseVersion)
      .maybeSingle(),
  ])
  if (!article) throw new ArticleNotFoundError('Article not found')
  if (article.current_version !== args.baseVersion || !base) {
    throw new ArticleConflictError('This article changed since you opened it. Reload to see the latest version.')
  }
  const version = args.baseVersion + 1
  const summary = args.summary !== undefined ? args.summary : base.summary
  const authorName = args.authorName !== undefined ? args.authorName : base.author_name
  const { error: vErr } = await supabase.from('approved_article_versions').insert({
    article_id: args.articleId,
    version,
    title: args.title,
    body_md: args.body,
    summary,
    author_name: authorName,
    created_by: args.actor,
  })
  if (vErr) {
    if (vErr.code === '23505') throw new ArticleConflictError('Someone else saved a new version first. Reload to see it.')
    throw new Error(`Could not save version: ${vErr.message}`)
  }

  try {
    return await finishNewVersion(supabase, {
      ...args,
      version,
      article,
      summary,
      authorName,
      changed: {
        summary: summary !== base.summary,
        authorName: authorName !== base.author_name,
      },
    })
  } catch (err) {
    // Undo the version row (its locks cascade) so the next save from the same
    // base isn't refused as a conflict forever.
    await supabase
      .from('approved_article_versions')
      .delete()
      .eq('article_id', args.articleId)
      .eq('version', version)
      .then(({ error }) => {
        if (error) console.error(`[approved-content] could not undo v${version} of ${args.articleId}:`, error.message)
      })
    throw err
  }
}

async function finishNewVersion(
  supabase: ServerClient,
  args: {
    articleId: string
    baseVersion: number
    version: number
    title: string
    body: string
    summary: string | null
    authorName: string | null
    actor: string
    article: {
      status: string
      source: string
      source_ref: Json | null
      title: string
      summary: string | null
      author_name: string | null
      leak_matches: Json
    }
    changed: { summary: boolean; authorName: boolean }
  },
): Promise<{ version: number; droppedLocks: string[]; status: ArticleStatus; leakMatches: LeakMatch[] }> {
  const { article, version } = args
  const prior = await loadLocks(supabase, args.articleId, args.baseVersion)
  const { carried, dropped } = carryLocks(prior, args.body)
  await insertLocks(supabase, args.articleId, version, carried, args.actor)

  const leakMatches = await leakMatchesFor(supabase, article.source as ArticleSource, article.source_ref, `${args.title}\n${args.summary ?? ''}\n${args.body}`)
  const current = isArticleStatus(article.status) ? article.status : 'draft'
  const status: ArticleStatus = leakMatches.length && current !== 'retired' ? 'draft' : statusAfterEdit(current)

  const { data: moved, error: aErr } = await supabase
    .from('approved_articles')
    .update({
      current_version: version,
      title: args.title,
      // Copy of the current version's values, for the library lists.
      summary: args.summary,
      author_name: args.authorName,
      status,
      leak_matches: asJson(leakMatches),
      updated_at: new Date().toISOString(),
    })
    .eq('id', args.articleId)
    .eq('current_version', args.baseVersion)
    .select('id')
  if (aErr || !moved?.length) {
    throw new ArticleConflictError('Someone else saved a new version first. Reload to see it.')
  }
  try {
    await logEvent(supabase, {
      articleId: args.articleId,
      version,
      actor: args.actor,
      action: 'edited',
      detail: {
        fromVersion: args.baseVersion,
        summaryChanged: args.changed.summary,
        bylineChanged: args.changed.authorName,
        droppedLocks: dropped.map((l) => l.exactText),
        statusFrom: current,
        statusTo: status,
      },
    })
  } catch (err) {
    // The article already points at the new version: move it back before the
    // caller deletes that version, or it would point at a missing row.
    const { error: undoErr } = await supabase
      .from('approved_articles')
      .update({
        current_version: args.baseVersion,
        title: article.title,
        summary: article.summary,
        author_name: article.author_name,
        leak_matches: article.leak_matches,
        status: current,
        updated_at: new Date().toISOString(),
      })
      .eq('id', args.articleId)
      .eq('current_version', version)
    if (undoErr) console.error(`[approved-content] could not move ${args.articleId} back to v${args.baseVersion}:`, undoErr.message)
    throw err
  }
  return { version, droppedLocks: dropped.map((l) => l.exactText), status, leakMatches }
}

// Replace a version's locks (the caller has checked each occurs in its text).
// Any change to the set sends an approved article back to review.
export async function replaceLocks(args: {
  articleId: string
  version: number
  locks: Array<ArticleLock & { state: 'suggested' | 'confirmed' }>
  actor: string
}): Promise<void> {
  const supabase = createServerClient()
  const before = await loadLocks(supabase, args.articleId, args.version)
  // New rows first, then remove the old ones by id: a failed insert leaves the
  // previous lock set intact instead of a version with no locks.
  await insertLocks(supabase, args.articleId, args.version, args.locks, args.actor)
  if (before.length) {
    const { error } = await supabase.from('approved_article_locks').delete().in('id', before.map((l) => l.id))
    if (error) throw new Error(`Could not update locks: ${error.message}`)
  }

  const key = (l: { lockType: string; exactText: string; state: string }) => `${l.lockType}|${l.exactText}|${l.state}`
  const beforeKeys = new Set(before.map(key))
  const afterKeys = new Set(args.locks.map(key))
  const changed = before.length !== args.locks.length || [...afterKeys].some((k) => !beforeKeys.has(k))
  if (!changed) return

  const { data: article } = await supabase.from('approved_articles').select('status').eq('id', args.articleId).maybeSingle()
  const current = isArticleStatus(article?.status) ? article.status : 'draft'
  const status = statusAfterEdit(current)
  if (status !== current) {
    await supabase.from('approved_articles').update({ status, updated_at: new Date().toISOString() }).eq('id', args.articleId)
  }
  await logEvent(supabase, {
    articleId: args.articleId,
    version: args.version,
    actor: args.actor,
    action: 'locks_changed',
    detail: {
      confirmed: args.locks.filter((l) => l.state === 'confirmed').map((l) => l.exactText),
      added: args.locks.filter((l) => !before.some((b) => b.exactText === l.exactText && b.lockType === l.lockType)).map((l) => l.exactText),
      removed: before.filter((b) => !args.locks.some((l) => l.exactText === b.exactText && l.lockType === b.lockType)).map((b) => b.exactText),
      ...(status !== current ? { statusFrom: current, statusTo: status } : {}),
    },
  })
}

export async function replaceTags(args: {
  articleId: string
  version: number
  tags: Array<{ kind: TagKind; value: string }>
  actor: string
}): Promise<void> {
  const supabase = createServerClient()
  const clean = new Map<string, { kind: TagKind; value: string }>()
  for (const t of args.tags) {
    const value = t.value.trim().slice(0, 80)
    if (value) clean.set(`${t.kind}|${value.toLowerCase()}`, { kind: t.kind, value })
  }
  // Change only the difference, adding before removing: a failed write never
  // leaves the article with fewer tags than it had.
  const { data: existing, error } = await supabase
    .from('approved_article_tags')
    .select('id, kind, value')
    .eq('article_id', args.articleId)
  if (error) throw new Error(`Could not update tags: ${error.message}`)
  const have = new Map((existing ?? []).map((t) => [`${t.kind}|${t.value.toLowerCase()}`, t]))
  const added = [...clean.entries()].filter(([k]) => !have.has(k)).map(([, t]) => t)
  const removed = [...have.entries()].filter(([k]) => !clean.has(k)).map(([, t]) => t.id)
  // Same tag, new capitalisation: update it in place.
  const recased = [...clean.entries()].flatMap(([k, t]) => {
    const old = have.get(k)
    return old && old.value !== t.value ? [{ id: old.id, value: t.value }] : []
  })
  for (const r of recased) {
    const { error: upErr } = await supabase.from('approved_article_tags').update({ value: r.value }).eq('id', r.id)
    if (upErr) throw new Error(`Could not update tags: ${upErr.message}`)
  }
  if (added.length) {
    const { error: insErr } = await supabase
      .from('approved_article_tags')
      .insert(added.map((t) => ({ article_id: args.articleId, kind: t.kind, value: t.value })))
    if (insErr) throw new Error(`Could not update tags: ${insErr.message}`)
  }
  if (removed.length) {
    const { error: delErr } = await supabase.from('approved_article_tags').delete().in('id', removed)
    if (delErr) throw new Error(`Could not update tags: ${delErr.message}`)
  }
  await logEvent(supabase, {
    articleId: args.articleId,
    version: args.version,
    actor: args.actor,
    action: 'tags_changed',
    detail: { tags: [...clean.values()] },
  })
}

// The approved version a client copy is written from, with its confirmed locks.
export async function loadApprovedSource(
  supabase: ServerClient,
  articleId: string,
  version: number,
  attribution: boolean,
): Promise<ApprovedSource> {
  const [{ data: article }, { data: v }] = await Promise.all([
    supabase.from('approved_articles').select('status, approved_version').eq('id', articleId).maybeSingle(),
    supabase
      .from('approved_article_versions')
      .select('title, body_md, author_name')
      .eq('article_id', articleId)
      .eq('version', version)
      .maybeSingle(),
  ])
  if (!article || !v) throw new Error('The approved article this post is written from no longer exists')
  // Retiring is how a wrong figure is recalled: nothing drafts from it after that.
  if (article.status === 'retired') throw new Error('The approved article this post is written from was retired, so it was not drafted')
  // A restored article has no approved version until it is approved again, so
  // posts queued from the recalled text stay recalled.
  if (article.approved_version === null) {
    throw new Error('The approved article this post is written from was recalled and is not approved again yet, so it was not drafted')
  }
  // Retiring recalls every version up to the one current at the time. A
  // recalled version stays recalled after a later approval, unless that
  // approval was of this same version again.
  if (version !== article.approved_version) {
    const { data: recall, error: recallErr } = await supabase
      .from('approved_article_events')
      .select('version')
      .eq('article_id', articleId)
      .eq('action', 'retired')
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (recallErr) throw new Error(`Could not check whether the approved article was recalled: ${recallErr.message}`)
    if (recall?.version != null && version <= recall.version) {
      throw new Error('The approved version this post is written from was recalled, so it was not drafted. Send the newly approved version instead.')
    }
  }
  const locks = await loadLocks(supabase, articleId, version, { confirmedOnly: true })
  return {
    articleId,
    version,
    title: v.title,
    body: v.body_md,
    locks,
    // The byline approved with this version, not the article's current one.
    authorName: v.author_name,
    attribution,
  }
}
