import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { requireLibraryEditor } from '@/lib/auth/access'
import { cleanText, MAX_ARTICLE_CHARS, type SaveVersionRequest } from '@/lib/approved-content/api-types'
import { ArticleConflictError, ArticleNotFoundError, saveNewVersion } from '@/lib/approved-content/store'
import { isUuid } from '@/lib/validation/uuid'

export const runtime = 'nodejs'

// POST — save edited text as a new version. `baseVersion` is the version the
// editor opened; a stale one is a 409 so nobody overwrites another edit.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  let body: SaveVersionRequest
  try {
    body = (await req.json()) as SaveVersionRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const title = cleanText(body.title, 300)
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if (!title || text.length < 200) return NextResponse.json({ error: 'A title and the article text are required' }, { status: 400 })
  if (text.length > MAX_ARTICLE_CHARS) return NextResponse.json({ error: 'The article is too long' }, { status: 400 })
  if (!Number.isInteger(body.baseVersion)) return NextResponse.json({ error: 'baseVersion is required' }, { status: 400 })

  try {
    const result = await saveNewVersion({
      articleId: id,
      baseVersion: body.baseVersion as number,
      title,
      body: text,
      actor: auth.user.id,
    })
    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof ArticleNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 })
    if (err instanceof ArticleConflictError) return NextResponse.json({ error: err.message }, { status: 409 })
    return internalError('approved-content:save-version', err, 'Could not save the new version')
  }
}
