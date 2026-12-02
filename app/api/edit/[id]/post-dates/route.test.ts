import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  StaleErr: class StaleErr extends Error {},
  ctx: null as unknown,
  version: '2026.09.17' as string | null,
  push: vi.fn(async (..._a: unknown[]) => ({ commitSha: 'c', fileCount: 0 })),
  tree: ['a', 'b', 'c'].map((n) => ({ path: `content/posts/${n}.md`, sha: `sha-${n}`, type: 'blob' as const })),
  contents: null as null | Record<string, string>,
  stale: false,
}))

vi.mock('../_helpers', () => ({ resolveEditContext: async () => h.ctx }))
vi.mock('@/lib/design/capabilities-read', () => ({ readDraftTemplateVersion: async () => h.version }))
vi.mock('@/lib/github/repo-files', () => ({
  DRAFT_BRANCH: 'draft',
  StaleShaError: h.StaleErr,
  ensureDraftBranch: vi.fn(),
  listTree: async () => h.tree,
  readTextBlobs: async (_s: string, es: { path: string }[]) =>
    es.map((e) => ({ path: e.path, content: h.contents?.[e.path] ?? `---\ntitle: ${e.path}\ndate: 2025-01-01\n---\nBody\n` })),
  pushEntriesToBranch: async (...a: unknown[]) => {
    if (h.stale) throw new h.StaleErr('stale')
    return h.push(...a)
  },
}))

import { GET, POST } from './route'

const PATHS = ['content/posts/a.md', 'content/posts/b.md', 'content/posts/c.md']
function call(body: unknown) {
  return POST(new Request('http://x/api/edit/s/post-dates', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: 's' }),
  })
}

describe('POST /api/edit/[id]/post-dates', () => {
  beforeEach(() => {
    h.ctx = { githubRepo: 'repo', adminEmail: 'a@x.com', adminName: 'A' }
    h.version = '2026.09.17'
    h.push.mockClear()
    h.stale = false
    h.contents = null
  })

  it('spreads dates in request order in one commit', async () => {
    const res = await call({ paths: PATHS, mode: 'spread', start: '2026-01-05', everyNDays: 7 })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { updated: { path: string; date: string }[] }
    expect(data.updated.map((u) => u.date)).toEqual(['2026-01-05', '2026-01-12', '2026-01-19'])
    expect(h.push).toHaveBeenCalledTimes(1)
    const entries = h.push.mock.calls[0]![2] as { path: string; content: string }[]
    expect(entries.map((e) => e.path)).toEqual(PATHS)
    expect(entries[1]!.content).toContain('date: 2026-01-12')
  })

  it('skips files whose date is already equal', async () => {
    const res = await call({ paths: PATHS, mode: 'set', start: '2025-01-01' })
    expect(((await res.json()) as { updated: unknown[] }).updated).toEqual([])
    expect(h.push).not.toHaveBeenCalled()
  })

  it('rejects traversal, non-post and duplicate paths with 400', async () => {
    expect((await call({ paths: ['content/posts/../pages/x.md'], mode: 'set', start: '2026-01-05' })).status).toBe(400)
    expect((await call({ paths: ['content/pages/x.md'], mode: 'set', start: '2026-01-05' })).status).toBe(400)
    expect((await call({ paths: [PATHS[0], PATHS[0]], mode: 'set', start: '2026-01-05' })).status).toBe(400)
    expect((await call({ paths: PATHS, mode: 'spread', start: '2026-01-05', everyNDays: 0 })).status).toBe(400)
  })

  it('returns 422 for a future date on an old template', async () => {
    h.version = '2026.09.16'
    const res = await call({ paths: PATHS, mode: 'set', start: '2099-01-01' })
    expect(res.status).toBe(422)
    expect(h.push).not.toHaveBeenCalled()
  })

  it('returns 401 when unauthenticated', async () => {
    h.ctx = NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    expect((await call({ paths: PATHS, mode: 'set', start: '2026-01-05' })).status).toBe(401)
  })

  it('returns 409 on a stale sha', async () => {
    h.stale = true
    expect((await call({ paths: PATHS, mode: 'set', start: '2026-01-05' })).status).toBe(409)
  })

  it('returns 404 for a post missing from the draft tree', async () => {
    const res = await call({ paths: ['content/posts/zzz.md'], mode: 'set', start: '2026-01-05' })
    expect(res.status).toBe(404)
  })

  it('returns 400 for more than 200 paths', async () => {
    const paths = Array.from({ length: 201 }, (_, i) => `content/posts/p${i}.md`)
    expect((await call({ paths, mode: 'set', start: '2026-01-05' })).status).toBe(400)
  })
})

describe('GET /api/edit/[id]/post-dates', () => {
  beforeEach(() => {
    h.ctx = { githubRepo: 'repo', adminEmail: 'a@x.com', adminName: 'A' }
  })

  it('lists draft posts sorted by date desc then path, with fallbacks', async () => {
    h.version = '2026.09.17'
    h.contents = {
      'content/posts/a.md': '---\ntitle: "Quoted Title"\ndate: "2026-02-01"\n---\nB\n',
      'content/posts/b.md': '---\ndate: 2099-01-01\n---\nB\n',
      'content/posts/c.md': '---\ntitle: No Date\n---\nB\n',
    }
    const res = await GET(new Request('http://x'), { params: Promise.resolve({ id: 's' }) })
    const data = (await res.json()) as { posts: { path: string; title: string; date: string; scheduled: boolean }[]; templateSupportsScheduling: boolean; today: string }
    expect(data.templateSupportsScheduling).toBe(true)
    expect(data.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(data.posts).toEqual([
      { path: 'content/posts/b.md', title: 'b', date: '2099-01-01', scheduled: true },
      { path: 'content/posts/a.md', title: 'Quoted Title', date: '2026-02-01', scheduled: false },
      { path: 'content/posts/c.md', title: 'No Date', date: '', scheduled: false },
    ])
    h.version = '2026.09.16'
    const old = await GET(new Request('http://x'), { params: Promise.resolve({ id: 's' }) })
    expect(((await old.json()) as { templateSupportsScheduling: boolean }).templateSupportsScheduling).toBe(false)
  })
})
