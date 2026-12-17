import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { hasCapability, requireLibraryAccess } from '@/lib/auth/access'
import { cleanText, type StatusAction, type StatusRequest } from '@/lib/approved-content/api-types'
import { logEvent } from '@/lib/approved-content/store'
import { isArticleStatus, type ArticleStatus, type EventAction } from '@/lib/approved-content/types'
import { approvalBlockedReason, canTransition, contentActorsOf } from '@/lib/approved-content/workflow'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'

export const runtime = 'nodejs'

const TARGET: Record<StatusAction, ArticleStatus> = {
  submit: 'in_review',
  approve: 'approved',
  reject: 'draft',
  retire: 'retired',
  restore: 'draft',
}

const EVENT: Record<StatusAction, EventAction> = {
  submit: 'submitted',
  approve: 'approved',
  reject: 'rejected',
  retire: 'retired',
  restore: 'restored',
}

// POST { action } — move an article through review.
//  submit / retire / restore: managers. approve / reject: content reviewers
//  (admins hold it). Nobody approves a version they created or edited.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryAccess()
  if (auth instanceof NextResponse) return auth
  const { user } = auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: StatusRequest
  try {
    body = (await req.json()) as StatusRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const action = body.action
  if (!action || !(action in TARGET)) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const reviewerAction = action === 'approve' || action === 'reject'
  if (reviewerAction ? !hasCapability(user, 'content_reviewer') : !hasCapability(user, 'manager')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const supabase = createServerClient()
  const { data: article } = await supabase
    .from('approved_articles')
    .select('status, current_version, approved_version, leak_matches')
    .eq('id', id)
    .maybeSingle()
  if (!article) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const from = isArticleStatus(article.status) ? article.status : 'draft'
  const to = TARGET[action]
  if (!canTransition(from, to)) {
    return NextResponse.json({ error: `A ${from.replace('_', ' ')} article can't be moved to ${to.replace('_', ' ')}` }, { status: 409 })
  }
  const version = article.current_version

  // Submit and approve both need a clean draft: no source-client details, no
  // unconfirmed locks (a lock can be added while the version is in review).
  if (action === 'submit' || action === 'approve') {
    const leaks = Array.isArray(article.leak_matches) ? article.leak_matches.length : 0
    if (leaks) {
      return NextResponse.json(
        { error: `The draft still names the client it came from (${leaks} match${leaks === 1 ? '' : 'es'}). Edit them out first.` },
        { status: 422 },
      )
    }
    const { count } = await supabase
      .from('approved_article_locks')
      .select('id', { count: 'exact', head: true })
      .eq('article_id', id)
      .eq('version', version)
      .eq('state', 'suggested')
    if (count) {
      return NextResponse.json({ error: `Confirm or remove the ${count} suggested lock${count === 1 ? '' : 's'} first.` }, { status: 422 })
    }
  }

  if (action === 'approve') {
    const [{ data: v }, { data: events }] = await Promise.all([
      supabase.from('approved_article_versions').select('created_by').eq('article_id', id).eq('version', version).single(),
      supabase.from('approved_article_events').select('action, actor').eq('article_id', id).eq('version', version),
    ])
    const blocked = approvalBlockedReason(user.id, {
      versionCreatedBy: v?.created_by ?? null,
      editors: contentActorsOf(events ?? []),
    })
    if (blocked) return NextResponse.json({ error: blocked }, { status: 403 })
  }

  // The retire event is the recall record (see loadApprovedSource), so it is
  // written first: if the status change then fails, the worst case is an
  // extra recall, never a missing one.
  if (action === 'retire') {
    try {
      await logEvent(supabase, { articleId: id, version, actor: user.id, action: 'retired', detail: { from, to, note: cleanText(body.note, 1000) } })
    } catch (err) {
      return internalError('approved-content:retire-event', err, 'Could not retire the article')
    }
  }

  const now = new Date().toISOString()
  const { data: moved, error } = await supabase
    .from('approved_articles')
    .update({
      status: to,
      ...(action === 'approve' ? { approved_version: version } : {}),
      // Retire recalls the approved text. Restoring makes it editable again,
      // not sendable: it must be approved again before any client gets it.
      ...(action === 'restore' ? { approved_version: null } : {}),
      updated_at: now,
    })
    .eq('id', id)
    .eq('status', from)
    .eq('current_version', version)
    .select('id')
  if (error?.code === '23505' && action === 'restore') {
    return NextResponse.json(
      { error: 'That client post was promoted again after this article was retired. Use the newer article instead.' },
      { status: 409 },
    )
  }
  if (error) return internalError('approved-content:status', error, 'Could not change the status')
  if (!moved?.length) return NextResponse.json({ error: 'The article changed meanwhile. Reload and try again.' }, { status: 409 })

  if (action !== 'retire') {
    await logEvent(supabase, {
      articleId: id,
      version,
      actor: user.id,
      action: EVENT[action],
      detail: { from, to, note: cleanText(body.note, 1000) },
    })
  }
  return NextResponse.json({ ok: true, status: to })
}
