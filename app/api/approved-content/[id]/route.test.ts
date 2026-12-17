import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  article: { facts_as_of: null as string | null, review_by: null as string | null, current_version: 3, title: 'T', status: 'approved' },
  current: { title: 'T', body_md: 'Body text', summary: 'Old summary' as string | null, author_name: 'Jane' as string | null },
  updates: [] as Array<{ table: string; values: unknown }>,
  saveNewVersion: vi.fn(),
  logEvent: vi.fn(),
}))

vi.mock('@/lib/auth/access', () => ({
  requireLibraryEditor: vi.fn(async () => ({ user: { id: 'u1', isAdmin: true } })),
  requireLibraryAccess: vi.fn(),
  getAccessibleSessionIds: vi.fn(),
  hasCapability: vi.fn(),
}))
vi.mock('@/lib/approved-content/store', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, saveNewVersion: h.saveNewVersion, logEvent: h.logEvent }
})
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        update(values: unknown) {
          h.updates.push({ table, values })
          return builder
        },
        maybeSingle: async () => ({ data: table === 'approved_articles' ? h.article : h.current }),
        then(resolve: (v: unknown) => void) {
          resolve({ data: null, error: null })
        },
      }
      return builder
    },
  }),
}))

import { PATCH } from './route'

const params = Promise.resolve({ id: '11111111-1111-1111-1111-111111111111' })
const patch = (body: unknown) =>
  PATCH(new Request('http://test', { method: 'PATCH', body: JSON.stringify(body) }), { params })

beforeEach(() => {
  h.article = { facts_as_of: null, review_by: null, current_version: 3, title: 'T', status: 'approved' }
  h.current = { title: 'T', body_md: 'Body text', summary: 'Old summary', author_name: 'Jane' }
  h.updates = []
  h.saveNewVersion.mockReset()
  h.saveNewVersion.mockResolvedValue({ version: 4, droppedLocks: [], status: 'in_review', leakMatches: [] })
  h.logEvent.mockReset()
})

describe('PATCH /api/approved-content/[id]', () => {
  it('saves a byline change as a new version of the current text', async () => {
    const res = await patch({ baseVersion: 3, authorName: 'Jane Smith, CPA', summary: 'Old summary' })
    expect(res.status).toBe(200)
    expect(h.saveNewVersion).toHaveBeenCalledWith(
      expect.objectContaining({ baseVersion: 3, title: 'T', body: 'Body text', authorName: 'Jane Smith, CPA', summary: 'Old summary' }),
    )
    // The article row is never written directly for byline / summary.
    expect(h.updates).toEqual([])
  })

  it('saves dates in place without a new version when the byline and summary are unchanged', async () => {
    const res = await patch({ baseVersion: 3, authorName: 'Jane', summary: 'Old summary', reviewBy: '2027-01-31' })
    expect(res.status).toBe(200)
    expect(h.saveNewVersion).not.toHaveBeenCalled()
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0].values).toMatchObject({ review_by: '2027-01-31' })
    expect(h.logEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'details_changed' }))
  })

  it('refuses a summary change from a stale editor', async () => {
    const res = await patch({ baseVersion: 2, summary: 'New summary' })
    expect(res.status).toBe(409)
    expect(h.saveNewVersion).not.toHaveBeenCalled()
  })

  it('refuses a byline change on a retired article', async () => {
    h.article.status = 'retired'
    const res = await patch({ baseVersion: 3, authorName: 'Someone else' })
    expect(res.status).toBe(409)
    expect(h.saveNewVersion).not.toHaveBeenCalled()
  })
})
