import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { isScheduled, isValidPostDate, spreadDates, templateSupportsScheduling, todayInSiteTz } from '@/lib/content/post-dates'
import { setPostDate } from '@/lib/content/post-dates-bulk'
import { readDraftTemplateVersion } from '@/lib/design/capabilities-read'
import { splitFile } from '@/lib/editor/frontmatter'
import { validatePostDateEdit } from '@/lib/editor/post-date-guard'
import { DRAFT_BRANCH, ensureDraftBranch, listTree, pushEntriesToBranch, readTextBlobs, StaleShaError } from '@/lib/github/repo-files'
import { resolveEditContext } from '../_helpers'
import { safePath } from '../_path'

export const runtime = 'nodejs'

const POST_FILE_RE = /^content\/posts\/[^/]+\.md$/
const MAX_PATHS = 200

export interface PostDatesRequest {
  paths: string[]
  mode: 'set' | 'spread'
  start: string
  everyNDays?: number
}
export interface PostDateRow {
  path: string
  title: string
  date: string
  scheduled: boolean
}
export interface PostDatesGetResponse {
  posts: PostDateRow[]
  templateSupportsScheduling: boolean
  today: string
}
export interface PostDatesPostResponse {
  updated: { path: string; date: string }[]
}

type Params = { params: Promise<{ id: string }> }

const unquote = (v: string | undefined) => (v ?? '').trim().replace(/^(["'])(.*)\1$/, '$2').trim()

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params
  const ctx = await resolveEditContext(id)
  if (ctx instanceof NextResponse) return ctx
  try {
    const today = todayInSiteTz()
    const tree = await listTree(ctx.githubRepo, DRAFT_BRANCH, 'content/posts/')
    const entries = tree.filter((t) => t.type === 'blob' && POST_FILE_RE.test(t.path))
    const [blobs, version] = await Promise.all([readTextBlobs(ctx.githubRepo, entries), readDraftTemplateVersion(ctx.githubRepo)])
    const posts: PostDateRow[] = blobs.map((b) => {
      const fields = splitFile(b.content).frontmatter?.fields ?? {}
      const date = unquote(fields.date)
      const slug = b.path.replace(/^.*\//, '').replace(/\.md$/, '')
      return { path: b.path, title: unquote(fields.title) || slug, date, scheduled: date !== '' && isScheduled(date, today) }
    })
    posts.sort((a, b) => (a.date === b.date ? a.path.localeCompare(b.path) : a.date < b.date ? 1 : -1))
    const body: PostDatesGetResponse = { posts, templateSupportsScheduling: templateSupportsScheduling(version), today }
    return NextResponse.json(body)
  } catch (err) {
    return internalError('post-dates:get', err, 'Could not load post dates')
  }
}

export async function POST(req: Request, { params }: Params) {
  const { id } = await params
  const ctx = await resolveEditContext(id)
  if (ctx instanceof NextResponse) return ctx
  let body: PostDatesRequest
  try {
    body = (await req.json()) as PostDatesRequest
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const bad = (error: string) => NextResponse.json({ error }, { status: 400 })
  if (!body || !Array.isArray(body.paths) || body.paths.length === 0 || body.paths.some((p) => typeof p !== 'string')) {
    return bad('paths must be a non-empty array')
  }
  if (body.paths.length > MAX_PATHS) return bad(`At most ${MAX_PATHS} posts per change`)
  if (body.mode !== 'set' && body.mode !== 'spread') return bad("mode must be 'set' or 'spread'")
  if (typeof body.start !== 'string' || !isValidPostDate(body.start)) return bad('start must be a real date in YYYY-MM-DD format')
  if (body.mode === 'spread' && !(Number.isInteger(body.everyNDays) && body.everyNDays! >= 1 && body.everyNDays! <= 365)) {
    return bad('everyNDays must be a whole number from 1 to 365')
  }
  const paths: string[] = []
  for (const raw of body.paths) {
    const p = safePath(raw)
    if (!p || !POST_FILE_RE.test(p)) return bad('Only posts under content/posts/ can be changed')
    paths.push(p)
  }
  if (new Set(paths).size !== paths.length) return bad('Duplicate paths')

  try {
    const dates = body.mode === 'spread' ? spreadDates(body.start, paths.length, body.everyNDays!) : paths.map(() => body.start)
    await ensureDraftBranch(ctx.githubRepo)
    const tree = await listTree(ctx.githubRepo, DRAFT_BRANCH, 'content/posts/')
    const shaByPath = new Map(tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]))
    const missing = paths.find((p) => !shaByPath.has(p))
    if (missing) return NextResponse.json({ error: `Post not found: ${missing}` }, { status: 404 })
    const [blobs, version] = await Promise.all([
      readTextBlobs(ctx.githubRepo, paths.map((p) => ({ path: p, sha: shaByPath.get(p)! }))),
      readDraftTemplateVersion(ctx.githubRepo),
    ])
    const today = todayInSiteTz()
    const entries: { path: string; content: string; expectedBlobSha: string }[] = []
    const updated: { path: string; date: string }[] = []
    for (let i = 0; i < blobs.length; i++) {
      const { path, content } = blobs[i]!
      const date = dates[i]!
      const next = setPostDate(content, date)
      if (next === content) continue
      const error = validatePostDateEdit({ path, nextContent: next, prevContent: content, templateVersion: version, today })
      if (error) return NextResponse.json({ error }, { status: 422 })
      entries.push({ path, content: next, expectedBlobSha: shaByPath.get(path)! })
      updated.push({ path, date })
    }
    if (entries.length === 0) return NextResponse.json({ updated: [] } satisfies PostDatesPostResponse)
    await pushEntriesToBranch(ctx.githubRepo, DRAFT_BRANCH, entries, `Change post dates (${entries.length} post${entries.length === 1 ? '' : 's'})`, {
      authorName: ctx.adminName,
      authorEmail: ctx.adminEmail,
    })
    return NextResponse.json({ updated } satisfies PostDatesPostResponse)
  } catch (err) {
    if (err instanceof StaleShaError) {
      return NextResponse.json({ error: 'Posts changed in another tab — reload and try again' }, { status: 409 })
    }
    return internalError('post-dates:post', err, 'Could not change post dates')
  }
}
