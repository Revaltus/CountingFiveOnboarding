import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { requireLibraryEditor } from '@/lib/auth/access'
import type { ReplaceTagsRequest } from '@/lib/approved-content/api-types'
import { replaceTags } from '@/lib/approved-content/store'
import { isTagKind, type TagKind } from '@/lib/approved-content/types'
import { createServerClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/validation/uuid'

export const runtime = 'nodejs'

// PUT — replace the article's tags. Tags don't change the text, so no new
// version and no return to review.
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: ReplaceTagsRequest
  try {
    body = (await req.json()) as ReplaceTagsRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  if (!Array.isArray(body.tags) || body.tags.length > 60) return NextResponse.json({ error: 'Send up to 60 tags' }, { status: 400 })
  const tags: Array<{ kind: TagKind; value: string }> = []
  for (const t of body.tags) {
    if (!isTagKind(t?.kind) || typeof t?.value !== 'string') return NextResponse.json({ error: 'Invalid tag' }, { status: 400 })
    tags.push({ kind: t.kind, value: t.value })
  }

  const { data: article } = await createServerClient()
    .from('approved_articles')
    .select('current_version')
    .eq('id', id)
    .maybeSingle()
  if (!article) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    await replaceTags({ articleId: id, version: article.current_version, tags, actor: auth.user.id })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return internalError('approved-content:tags', err, 'Could not save the tags')
  }
}
