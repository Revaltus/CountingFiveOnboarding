import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { getAccessibleSessionIds, hasCapability, requireLibraryAccess, requireLibraryEditor } from '@/lib/auth/access'
import { cleanText, parseDateField, type ArticleDetailsRequest } from '@/lib/approved-content/api-types'
import { loadArticleDetail, scopeDetailForViewer } from '@/lib/approved-content/detail'
import { ArticleConflictError, ArticleNotFoundError, logEvent, saveNewVersion } from '@/lib/approved-content/store'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'
import type { Database } from '@/types/database'

export const runtime = 'nodejs'

// GET — one article with its current text, locks, versions, log and client
// copies. ?version=N shows an older version's text and locks.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryAccess()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const v = Number(new URL(req.url).searchParams.get('version'))
  try {
    const detail = await loadArticleDetail(id, Number.isInteger(v) && v > 0 ? { version: v } : {})
    if (!detail) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const article = scopeDetailForViewer(detail, {
      isManager: hasCapability(auth.user, 'manager'),
      accessibleSessionIds: await getAccessibleSessionIds(auth.user),
    })
    return NextResponse.json({ article })
  } catch (err) {
    return internalError('approved-content:detail', err, 'Could not load the article')
  }
}

// PATCH — byline, summary and the fact dates.
//  - The byline ("Contributed by" line) and summary (the writer's brief) reach
//    clients, so they belong to a version: changing either saves a new version
//    (same path as a text edit: back to review, locks carried, leak check),
//    and clients keep the approved version's values until it is approved.
//    `baseVersion` is required with them so a stale editor gets a 409.
//  - The fact dates are internal reminders and save in place.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: ArticleDetailsRequest
  try {
    body = (await req.json()) as ArticleDetailsRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const dates: Database['public']['Tables']['approved_articles']['Update'] = {}
  for (const [key, col] of [['factsAsOf', 'facts_as_of'], ['reviewBy', 'review_by']] as const) {
    if (key in body) {
      const d = parseDateField(body[key])
      if (d === undefined) return NextResponse.json({ error: 'Dates must be YYYY-MM-DD' }, { status: 400 })
      dates[col] = d
    }
  }
  const hasAuthor = 'authorName' in body
  const hasSummary = 'summary' in body
  if (!Object.keys(dates).length && !hasAuthor && !hasSummary) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
  }

  const supabase = createServerClient()
  const { data: before } = await supabase
    .from('approved_articles')
    .select('facts_as_of, review_by, current_version, title, status')
    .eq('id', id)
    .maybeSingle()
  if (!before) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Byline / summary: compare with the current version and save a new one if
  // either changed. Everything is checked before anything is written, and the
  // dates (idempotent) save before the version, so a retry after a failed
  // version save is never refused as stale.
  let versionArgs: { title: string; body: string; summary: string | null; authorName: string | null } | null = null
  if (hasAuthor || hasSummary) {
    const { data: cur } = await supabase
      .from('approved_article_versions')
      .select('title, body_md, summary, author_name')
      .eq('article_id', id)
      .eq('version', before.current_version)
      .maybeSingle()
    if (!cur) return NextResponse.json({ error: 'The article changed meanwhile. Reload and try again.' }, { status: 409 })
    const authorName = hasAuthor ? cleanText(body.authorName, 200) : cur.author_name
    const summary = hasSummary ? cleanText(body.summary, 600) : cur.summary
    if (authorName !== cur.author_name || summary !== cur.summary) {
      if (before.status === 'retired') {
        return NextResponse.json({ error: 'Restore the article before changing its byline or summary' }, { status: 409 })
      }
      if (body.baseVersion !== before.current_version) {
        return NextResponse.json({ error: 'This article changed since you opened it. Reload to see the latest version.' }, { status: 409 })
      }
      versionArgs = { title: cur.title, body: cur.body_md, summary, authorName }
    }
  }

  const datesChanged =
    ('facts_as_of' in dates && dates.facts_as_of !== before.facts_as_of) ||
    ('review_by' in dates && dates.review_by !== before.review_by)
  if (datesChanged) {
    const { error } = await supabase
      .from('approved_articles')
      .update({ ...dates, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (error) return internalError('approved-content:details', error, 'Could not save the dates')
    await logEvent(supabase, {
      articleId: id,
      version: before.current_version,
      actor: auth.user.id,
      action: 'details_changed',
      detail: { before: { factsAsOf: before.facts_as_of, reviewBy: before.review_by }, after: dates },
    })
  }
  let newVersion: Awaited<ReturnType<typeof saveNewVersion>> | null = null
  if (versionArgs) {
    try {
      newVersion = await saveNewVersion({ articleId: id, baseVersion: before.current_version, ...versionArgs, actor: auth.user.id })
    } catch (err) {
      if (err instanceof ArticleNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 })
      if (err instanceof ArticleConflictError) return NextResponse.json({ error: err.message }, { status: 409 })
      return internalError('approved-content:details-version', err, 'Could not save the byline and summary')
    }
  }
  return NextResponse.json({ ok: true, version: newVersion })
}
