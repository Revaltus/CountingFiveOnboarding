import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  files: {} as Record<string, { content: string; sha: string }>,
  changes: [] as { path: string; status: string; previousPath?: string }[],
  writes: [] as Array<{ path: string; content: string; branch: string; opts: Record<string, unknown> }>,
}))

vi.mock('@/lib/github/repo-files', () => {
  class FileNotFoundError extends Error {}
  return {
    DRAFT_BRANCH: 'draft',
    MAIN_BRANCH: 'main',
    FileNotFoundError,
    getDraftChangedPaths: async () => h.changes,
    readFile: async (_slug: string, path: string, branch: string) => {
      const f = h.files[`${branch}:${path}`]
      if (!f) throw new FileNotFoundError(path)
      return { path, ...f }
    },
    writeFile: async (_slug: string, path: string, content: string, branch: string, _msg: string, opts: Record<string, unknown>) => {
      h.writes.push({ path, content, branch, opts })
      return { commitSha: 'c', blobSha: 'b' }
    },
  }
})

import { pingIndexNowForChanges, stampLastmodOnDraft } from './lastmod-repo'

const NOW = new Date('2026-11-30T12:00:00.000Z')
const KEY = '0123456789abcdef0123456789abcdef'

beforeEach(() => {
  h.files = {}
  h.changes = []
  h.writes = []
  vi.unstubAllGlobals()
})

describe('stampLastmodOnDraft', () => {
  it('creates the manifest on first publish (no sha guard)', async () => {
    h.changes = [{ path: 'content/pages/about.md', status: 'modified' }]
    await stampLastmodOnDraft('r', NOW)
    expect(h.writes).toHaveLength(1)
    expect(h.writes[0]).toMatchObject({ path: 'content/lastmod.json', branch: 'draft', opts: {} })
    expect(JSON.parse(h.writes[0].content).files).toEqual({ 'content/pages/about.md': NOW.toISOString() })
  })

  it('updates with the existing sha, and skips the commit when nothing tracked changed', async () => {
    h.files['draft:content/lastmod.json'] = { content: '{"version":1,"files":{}}', sha: 's1' }
    h.changes = [{ path: 'content/posts/p.md', status: 'added' }]
    await stampLastmodOnDraft('r', NOW)
    expect(h.writes[0].opts).toEqual({ expectedSha: 's1' })
    h.writes = []
    h.changes = [{ path: 'content/nav.json', status: 'modified' }]
    await stampLastmodOnDraft('r', NOW)
    expect(h.writes).toHaveLength(0)
  })
})

describe('pingIndexNowForChanges', () => {
  const changes = [
    { path: 'content/pages/services--tax.md', status: 'modified' },
    { path: 'content/posts/hello.md', status: 'added' },
    { path: 'content/pages/old.md', status: 'removed' },
    { path: 'content/nav.json', status: 'modified' },
  ]

  it('skips staging hosts and sites without a key', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    expect(await pingIndexNowForChanges({ slug: 'r', liveSiteUrl: 'https://x.vercel.app', changes })).toMatchObject({ pinged: 0 })
    expect(await pingIndexNowForChanges({ slug: 'r', liveSiteUrl: 'https://firm.com', changes })).toMatchObject({
      pinged: 0,
      skipped: 'no IndexNow key',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts the changed public URLs with the key location', async () => {
    h.files['main:content/measurement.json'] = { content: JSON.stringify({ version: 1, indexNowKey: KEY }), sha: 'm' }
    h.files['main:content/blog.json'] = { content: JSON.stringify({ path: '/insights' }), sha: 'b' }
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/indexnow-key.txt') ? new Response(KEY) : new Response(null, { status: 202 })
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = await pingIndexNowForChanges({ slug: 'r', liveSiteUrl: 'https://www.firm.com/about', changes })
    expect(r).toEqual({ pinged: 2 })
    expect(fetchMock.mock.calls[0][0]).toBe('https://www.firm.com/indexnow-key.txt')
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.indexnow.org/indexnow')
    expect(JSON.parse(String(init.body))).toEqual({
      host: 'www.firm.com',
      key: KEY,
      keyLocation: 'https://www.firm.com/indexnow-key.txt',
      urlList: ['https://www.firm.com/services/tax', 'https://www.firm.com/insights/hello'],
    })
  })

  it('skips when the key file is not live yet', async () => {
    h.files['main:content/measurement.json'] = { content: JSON.stringify({ version: 1, indexNowKey: KEY }), sha: 'm' }
    const fetchMock = vi.fn(async () => new Response('Not found', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await pingIndexNowForChanges({ slug: 'r', liveSiteUrl: 'https://firm.com', changes })).toEqual({
      pinged: 0,
      skipped: 'key file not live yet',
    })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('throws on a rejected ping (the caller logs it)', async () => {
    h.files['main:content/measurement.json'] = { content: JSON.stringify({ version: 1, indexNowKey: KEY }), sha: 'm' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url.endsWith('.txt') ? new Response(KEY) : new Response(null, { status: 403 })))
    )
    await expect(pingIndexNowForChanges({ slug: 'r', liveSiteUrl: 'https://firm.com', changes })).rejects.toThrow(/403/)
  })
})
