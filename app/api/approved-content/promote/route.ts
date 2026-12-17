import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { getAccessibleSessionIds, requireLibraryEditor } from '@/lib/auth/access'
import { MAX_PROMOTE_PER_REQUEST, type PromoteRequest, type PromoteResult } from '@/lib/approved-content/api-types'
import { listPromoteCandidates, PromoteError, promotePost } from '@/lib/approved-content/promote'
import { createBudget, runWithPool } from '@/lib/content/generation-budget'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'

export const runtime = 'nodejs'
export const maxDuration = 600

// One promote = a neutralize call (≤150s) plus a lock-suggestion call (≤90s).
const PROMOTE_MIN_VIABLE_MS = 250_000
const CONCURRENCY = 3

// GET — finished client posts that could seed the library.
// ?sessionId= &batchId= &from=YYYY-MM-DD &to=YYYY-MM-DD &q=
export async function GET(req: Request) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  const url = new URL(req.url)
  const date = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
  try {
    const candidates = await listPromoteCandidates({
      allowedSessionIds: await getAccessibleSessionIds(auth.user),
      sessionId: isUuid(url.searchParams.get('sessionId')) ? url.searchParams.get('sessionId') : null,
      batchId: isUuid(url.searchParams.get('batchId')) ? url.searchParams.get('batchId') : null,
      from: date(url.searchParams.get('from')),
      to: date(url.searchParams.get('to')),
      q: url.searchParams.get('q')?.slice(0, 120) ?? null,
    })
    return NextResponse.json({ candidates })
  } catch (err) {
    return internalError('approved-content:promote-list', err, 'Could not load client posts')
  }
}

// POST { resourceIdeaIds } — promote up to 6 posts; each becomes its own draft.
export async function POST(req: Request) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  let body: PromoteRequest
  try {
    body = (await req.json()) as PromoteRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const ids = [...new Set((Array.isArray(body.resourceIdeaIds) ? body.resourceIdeaIds : []).filter(isUuid))]
  if (!ids.length) return NextResponse.json({ error: 'Select at least one post' }, { status: 400 })
  if (ids.length > MAX_PROMOTE_PER_REQUEST) {
    return NextResponse.json({ error: `Promote up to ${MAX_PROMOTE_PER_REQUEST} posts at a time` }, { status: 400 })
  }

  const allowed = await getAccessibleSessionIds(auth.user)
  if (allowed !== null) {
    const { data: rows } = await createServerClient().from('resource_ideas').select('id, session_id').in('id', ids)
    const allowedSet = new Set(allowed)
    if ((rows ?? []).some((r) => !allowedSet.has(r.session_id))) {
      return NextResponse.json({ error: 'Forbidden: one or more posts belong to clients not assigned to you' }, { status: 403 })
    }
  }

  const results = new Map<string, PromoteResult>()
  const budget = createBudget({ maxDurationMs: maxDuration * 1000 })
  const { skipped } = await runWithPool(
    ids,
    CONCURRENCY,
    budget,
    async (id) => {
      try {
        const { articleId, leaks } = await promotePost(id, auth.user.id)
        results.set(id, { resourceIdeaId: id, articleId, leaks })
      } catch (err) {
        if (!(err instanceof PromoteError)) console.error(`[approved-content] promote ${id} failed:`, err)
        results.set(id, {
          resourceIdeaId: id,
          error: err instanceof PromoteError ? err.message : 'Could not promote this post. Try again.',
        })
      }
    },
    PROMOTE_MIN_VIABLE_MS,
  )
  for (const id of skipped) results.set(id, { resourceIdeaId: id, error: 'Ran out of time; promote it again.' })
  return NextResponse.json({ results: ids.map((id) => results.get(id) as PromoteResult) })
}
