import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { requireLibraryAccess, requireLibraryEditor } from '@/lib/auth/access'
import { suggestLocks } from '@/lib/approved-content/ai'
import { listArticles } from '@/lib/approved-content/detail'
import { createArticle } from '@/lib/approved-content/store'
import { isArticleStatus, isTagKind } from '@/lib/approved-content/types'
import {
  cleanText,
  MAX_ARTICLE_CHARS,
  parseDateField,
  type ImportArticleRequest,
} from '@/lib/approved-content/api-types'

export const runtime = 'nodejs'
export const maxDuration = 300

// GET — the library. ?status=draft|in_review|approved|retired|needs_review,
// ?tag=kind:value, ?q=title search.
export async function GET(req: Request) {
  const auth = await requireLibraryAccess()
  if (auth instanceof NextResponse) return auth
  const url = new URL(req.url)
  const statusParam = url.searchParams.get('status')
  const status = statusParam === 'needs_review' || isArticleStatus(statusParam) ? statusParam : null
  const tagParam = url.searchParams.get('tag')
  let tag: { kind: 'industry' | 'category' | 'service' | 'audience'; value: string } | null = null
  if (tagParam?.includes(':')) {
    const [kind, ...rest] = tagParam.split(':')
    if (isTagKind(kind) && rest.join(':').trim()) tag = { kind, value: rest.join(':').trim() }
  }
  try {
    const articles = await listArticles({ status, tag, q: url.searchParams.get('q') })
    return NextResponse.json({ articles })
  } catch (err) {
    return internalError('approved-content:list', err, 'Could not load Approved content')
  }
}

// POST — import pasted text as a draft (v1). Lock candidates are suggested
// immediately; none protect anything until someone confirms them.
export async function POST(req: Request) {
  const auth = await requireLibraryEditor()
  if (auth instanceof NextResponse) return auth

  let body: ImportArticleRequest
  try {
    body = (await req.json()) as ImportArticleRequest
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const title = cleanText(body.title, 300)
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if (!title) return NextResponse.json({ error: 'A title is required' }, { status: 400 })
  if (text.length < 200) return NextResponse.json({ error: 'The article text is too short to import' }, { status: 400 })
  if (text.length > MAX_ARTICLE_CHARS) {
    return NextResponse.json({ error: `The article is longer than ${MAX_ARTICLE_CHARS.toLocaleString()} characters` }, { status: 400 })
  }
  const factsAsOf = parseDateField(body.factsAsOf ?? null)
  const reviewBy = parseDateField(body.reviewBy ?? null)
  if (factsAsOf === undefined || reviewBy === undefined) {
    return NextResponse.json({ error: 'Dates must be YYYY-MM-DD' }, { status: 400 })
  }

  try {
    const suggested = await suggestLocks(text, { createdBy: auth.user.id })
    const id = await createArticle({
      title,
      body: text,
      summary: cleanText(body.summary, 600),
      authorName: cleanText(body.authorName, 200),
      factsAsOf,
      reviewBy,
      source: 'import',
      suggestedLocks: suggested,
      actor: auth.user.id,
    })
    return NextResponse.json({ id, suggestedLocks: suggested.length })
  } catch (err) {
    return internalError('approved-content:import', err, 'Could not import the article')
  }
}
