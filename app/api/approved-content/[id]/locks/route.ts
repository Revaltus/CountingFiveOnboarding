import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { requireLibraryEditor } from '@/lib/auth/access'
import type { ReplaceLocksRequest } from '@/lib/approved-content/api-types'
import { normalizeLockValue } from '@/lib/approved-content/facts'
import { anchorFor } from '@/lib/approved-content/lock-carry'
import { ArticleConflictError, loadLocks, replaceLocks, saveNewVersion } from '@/lib/approved-content/store'
import { isLockKind, type ArticleLock } from '@/lib/approved-content/types'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'

export const runtime = 'nodejs'

const MAX_LOCKS = 200
const SECTION_KINDS = new Set(['table', 'legal', 'quote', 'other'])

// PUT — the full lock list for the CURRENT version (confirm, untick, add).
// Each lock must occur word for word in that version's text.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: ReplaceLocksRequest
  try {
    body = (await req.json()) as ReplaceLocksRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  if (!Array.isArray(body.locks) || body.locks.length > MAX_LOCKS) {
    return NextResponse.json({ error: `Send up to ${MAX_LOCKS} locks` }, { status: 400 })
  }

  const supabase = createServerClient()
  const { data: article } = await supabase
    .from('approved_articles')
    .select('current_version, approved_version, status, title')
    .eq('id', id)
    .maybeSingle()
  if (!article) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (body.version !== article.current_version) {
    return NextResponse.json({ error: 'A newer version was saved. Reload before changing locks.' }, { status: 409 })
  }
  if (article.status === 'retired') return NextResponse.json({ error: 'Restore the article before changing locks' }, { status: 400 })
  const { data: v } = await supabase
    .from('approved_article_versions')
    .select('body_md')
    .eq('article_id', id)
    .eq('version', article.current_version)
    .single()
  const text = v?.body_md ?? ''

  const locks: Array<ArticleLock & { state: 'suggested' | 'confirmed' }> = []
  const seen = new Set<string>()
  for (const raw of body.locks) {
    const exact = typeof raw?.exactText === 'string' ? raw.exactText.trim() : ''
    const lockType = raw?.lockType === 'section' ? 'section' : 'fact'
    const kind = isLockKind(raw?.kind) ? raw.kind : 'other'
    if (!exact || exact.length > 4000) return NextResponse.json({ error: 'Each lock needs its exact text' }, { status: 400 })
    if (!text.includes(exact)) {
      return NextResponse.json({ error: `"${exact.slice(0, 80)}" is not in the current text, copy it exactly` }, { status: 422 })
    }
    if (lockType === 'section' && !SECTION_KINDS.has(kind)) {
      return NextResponse.json({ error: 'A passage lock must be a table, legal wording, quote or other' }, { status: 400 })
    }
    const key = `${lockType}|${exact}`
    if (seen.has(key)) continue
    seen.add(key)
    locks.push({
      lockType,
      kind,
      exactText: exact,
      normalizedValue: lockType === 'fact' ? normalizeLockValue(exact, kind) : null,
      contextAnchor: anchorFor(text, exact),
      state: raw.state === 'confirmed' ? 'confirmed' : 'suggested',
    })
  }

  try {
    // The approved version is what clients receive, so its locks never change in
    // place: a lock change there makes a new version (same text) that goes back
    // to review, and the approved one keeps its reviewed locks.
    let version = article.current_version
    const existing = await loadLocks(supabase, id, version)
    const key = (l: { lockType: string; kind: string; exactText: string; state: string }) =>
      `${l.lockType}|${l.kind}|${l.exactText}|${l.state}`
    const before = new Set(existing.map(key))
    if (existing.length === locks.length && locks.every((l) => before.has(key(l)))) {
      return NextResponse.json({ ok: true, count: locks.length, version })
    }
    if (article.approved_version === article.current_version) {
      const created = await saveNewVersion({ articleId: id, baseVersion: version, title: article.title, body: text, actor: auth.user.id })
      version = created.version
    }
    await replaceLocks({ articleId: id, version, locks, actor: auth.user.id })
    return NextResponse.json({ ok: true, count: locks.length, version })
  } catch (err) {
    if (err instanceof ArticleConflictError) return NextResponse.json({ error: err.message }, { status: 409 })
    return internalError('approved-content:locks', err, 'Could not save the locks')
  }
}
