import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const m = vi.hoisted(() => ({ release: vi.fn(), jobs: [] as { session_id: string; github_repo: string }[] }))
vi.mock('@/lib/content/scheduled-release-repo', () => ({ releaseDuePosts: m.release }))
vi.mock('@/lib/github/repo-files', () => ({ StaleShaError: class StaleShaError extends Error {} }))
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      if (table === 'content_jobs') {
        const q = { select: () => q, not: () => q, gte: () => Promise.resolve({ data: m.jobs, error: null }) }
        return q
      }
      return { select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) }
    },
  }),
}))

import { GET } from './route'

const req = (auth?: string) => new Request('http://x/api/cron/release-scheduled-posts', { headers: auth ? { authorization: auth } : {} })

describe('release-scheduled-posts route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    m.jobs = [
      { session_id: 's1', github_repo: 'a' },
      { session_id: 's2', github_repo: 'b' },
    ]
  })
  afterEach(() => vi.unstubAllEnvs())

  it('fails closed when CRON_SECRET is unset', async () => {
    vi.stubEnv('CRON_SECRET', '')
    expect((await GET(req('Bearer undefined'))).status).toBe(500)
    expect(m.release).not.toHaveBeenCalled()
  })
  it('401s a missing or wrong bearer', async () => {
    vi.stubEnv('CRON_SECRET', 'sekret')
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req('Bearer nope'))).status).toBe(401)
    expect(m.release).not.toHaveBeenCalled()
  })
  it('keeps going after one repo throws', async () => {
    vi.stubEnv('CRON_SECRET', 'sekret')
    m.release.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ released: ['content/posts/x.md'] })
    const res = await GET(req('Bearer sekret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ sites: 2, released: [{ sessionId: 's2', paths: ['content/posts/x.md'] }] })
    expect(m.release).toHaveBeenCalledTimes(2)
  })
})
