import { describe, it, expect, vi, beforeEach } from 'vitest'
import { findDuePosts } from './scheduled-release'
import type { LastmodFile } from './lastmod-manifest'

const T = '2026-12-02'
const lm = (files: Record<string, string>): LastmodFile => ({ version: 1, files })
const P = (n: string) => `content/posts/${n}.md`

describe('findDuePosts', () => {
  it('releases a post dated today whose lastmod predates it', () => {
    expect(findDuePosts([{ path: P('a'), date: T }], lm({ [P('a')]: '2026-11-20T15:00:00Z' }), T)).toEqual([P('a')])
  })
  it('catches a missed run inside the window', () => {
    expect(findDuePosts([{ path: P('a'), date: '2026-11-30' }], lm({ [P('a')]: '2026-11-20T15:00:00Z' }), T)).toEqual([P('a')])
  })
  it('compares the stamp in site time (evening-before build still hid it)', () => {
    expect(findDuePosts([{ path: P('a'), date: T }], lm({ [P('a')]: '2026-12-02T02:00:00Z' }), T)).toEqual([P('a')])
  })
  it('is idempotent against the cron own stamp (05:00 ET same day)', () => {
    expect(findDuePosts([{ path: P('a'), date: T }], lm({ [P('a')]: '2026-12-02T10:00:00Z' }), T)).toEqual([])
  })
  it('treats an unparseable stamp as not due', () => {
    expect(findDuePosts([{ path: P('a'), date: T }], lm({ [P('a')]: 'garbage' }), T)).toEqual([])
  })
  it('window: today-7 excluded, today-6 included', () => {
    const files = lm({ [P('a')]: '2026-11-01T12:00:00Z', [P('b')]: '2026-11-01T12:00:00Z' })
    expect(findDuePosts([{ path: P('a'), date: '2026-11-25' }], files, T)).toEqual([])
    expect(findDuePosts([{ path: P('b'), date: '2026-11-26' }], files, T)).toEqual([P('b')])
  })
  it('skips already released, future, backdated, out-of-window and invalid dates', () => {
    const posts = [
      { path: P('rel'), date: T },
      { path: P('fut'), date: '2026-12-03' },
      { path: P('back'), date: '2025-01-01' },
            { path: P('old'), date: '2026-11-20' },
      { path: P('bad'), date: 'soon' },
    ]
    const files = lm({
      [P('rel')]: '2026-12-02T10:00:00Z',
      [P('fut')]: '2026-11-20T15:00:00Z',
      [P('back')]: '2026-11-20T15:00:00Z',
      [P('old')]: '2026-11-01T00:00:00Z',
      [P('bad')]: '2026-11-01T00:00:00Z',
    })
    expect(findDuePosts(posts, files, T)).toEqual([])
  })
})

const repo = vi.hoisted(() => ({
  listTree: vi.fn(),
  readTextBlobs: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  syncMainIntoDraft: vi.fn(),
  ping: vi.fn(),
}))
vi.mock('@/lib/github/repo-files', () => {
  class FileNotFoundError extends Error {}
  class StaleShaError extends Error {}
  return {
    MAIN_BRANCH: 'main',
    FileNotFoundError,
    StaleShaError,
    listTree: repo.listTree,
    readTextBlobs: repo.readTextBlobs,
    readFile: repo.readFile,
    writeFile: repo.writeFile,
    syncMainIntoDraft: repo.syncMainIntoDraft,
  }
})
vi.mock('@/lib/content/lastmod-repo', () => ({ pingIndexNowForChanges: repo.ping }))

describe('releaseDuePosts', () => {
  const now = new Date('2026-12-02T15:00:00Z')
  const post = (d: string) => `---\ntitle: "X"\ndate: "${d}"\n---\nbody\n`
  beforeEach(() => {
    vi.clearAllMocks()
    repo.listTree.mockResolvedValue([
      { type: 'blob', path: P('due'), sha: 's1' },
      { type: 'blob', path: P('other'), sha: 's2' },
    ])
    repo.writeFile.mockResolvedValue({ commitSha: 'c', blobSha: 'b' })
    repo.syncMainIntoDraft.mockResolvedValue({ synced: true, alreadyCurrent: false, mergeCommitSha: 'm' })
    repo.ping.mockResolvedValue({ pinged: 1 })
  })

  it('writes nothing when nothing is due', async () => {
    const { releaseDuePosts } = await import('./scheduled-release-repo')
    repo.readTextBlobs.mockResolvedValue([{ path: P('due'), content: post('2026-12-02') }])
    repo.readFile.mockResolvedValue({ content: JSON.stringify({ version: 1, files: { [P('due')]: '2026-12-02T10:00:00Z' } }), sha: 'L' })
    expect(await releaseDuePosts('slug', null, now)).toEqual({ released: [] })
    expect(repo.writeFile).not.toHaveBeenCalled()
    expect(repo.syncMainIntoDraft).not.toHaveBeenCalled()
  })

  it('stamps due paths on main, leaves others, then syncs draft', async () => {
    const { releaseDuePosts } = await import('./scheduled-release-repo')
    repo.readTextBlobs.mockResolvedValue([
      { path: P('due'), content: post('2026-12-02') },
      { path: P('other'), content: post('2026-12-20') },
    ])
    repo.readFile.mockResolvedValue({
      content: JSON.stringify({ version: 1, files: { [P('due')]: '2026-11-20T15:00:00Z', [P('other')]: '2026-11-21T15:00:00Z' } }),
      sha: 'L',
    })
    expect(await releaseDuePosts('slug', 'https://x.com', now)).toEqual({ released: [P('due')] })
    expect(repo.writeFile).toHaveBeenCalledTimes(1)
    const [slug, path, content, branch, , opts] = repo.writeFile.mock.calls[0]
    expect([slug, path, branch, opts]).toEqual(['slug', 'content/lastmod.json', 'main', { expectedSha: 'L' }])
    expect(JSON.parse(content).files).toEqual({ [P('due')]: now.toISOString(), [P('other')]: '2026-11-21T15:00:00Z' })
    expect(repo.syncMainIntoDraft).toHaveBeenCalledWith('slug')
    expect(repo.writeFile.mock.invocationCallOrder[0]).toBeLessThan(repo.syncMainIntoDraft.mock.invocationCallOrder[0])
  })
  it('no lastmod entry: due only inside the window and on/before today', () => {
    const none = lm({})
    expect(findDuePosts([{ path: P('a'), date: T }], none, T)).toEqual([P('a')])
    expect(findDuePosts([{ path: P('b'), date: '2026-11-26' }], none, T)).toEqual([P('b')])
    expect(findDuePosts([{ path: P('c'), date: '2026-11-25' }], none, T)).toEqual([])
    expect(findDuePosts([{ path: P('d'), date: '2026-12-03' }], none, T)).toEqual([])
  })
})
