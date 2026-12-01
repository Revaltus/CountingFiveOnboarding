import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  triggered: [] as string[],
  conns: [] as Array<Record<string, unknown>>,
  existing: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/lib/site-data/trigger', () => ({
  triggerInternal: vi.fn(async (path: string) => {
    h.triggered.push(path)
    return true
  }),
}))
vi.mock('@/lib/site-data/store', () => ({ monthlyKeys: vi.fn(async () => new Set(['gsc:2026-11'])) }))
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {
        select: () => b,
        or: async () => ({ data: h.conns, error: null }),
        eq: () => b,
        order: () => b,
        limit: async () => ({ data: h.existing, error: null }),
        maybeSingle: async () => ({ data: { live_site_url: 'https://firm.com' }, error: null }),
        insert: () => b,
        single: async () => ({ data: { id: 'rep-1' }, error: null }),
      }
      void table
      return b
    },
  }),
}))

import { GET } from './route'

const ORIGINAL = process.env.CRON_SECRET
const call = (auth?: string) => GET(new Request('http://x', { headers: auth ? { authorization: auth } : {} }))

beforeEach(() => {
  process.env.CRON_SECRET = 'sekret'
  h.triggered = []
  h.existing = []
  h.conns = [{ session_id: 'a', gsc_status: 'ok', ga4_status: 'unchecked', bing_status: 'unchecked', launch_date: '2026-08-18' }]
})
afterEach(() => {
  process.env.CRON_SECRET = ORIGINAL
  vi.useRealTimers()
})

describe('GET /api/cron/site-data-monthly', () => {
  it('fails closed without the secret or with a wrong bearer', async () => {
    delete process.env.CRON_SECRET
    expect((await call('Bearer undefined')).status).toBe(500)
    process.env.CRON_SECRET = 'sekret'
    expect((await call('Bearer nope')).status).toBe(401)
    expect(h.triggered).toHaveLength(0)
  })

  it('fans out a capture per connected client', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-02T09:00:00Z'))
    const body = await (await call('Bearer sekret')).json()
    expect(body).toMatchObject({ clients: 1, captures: 1, drafted: 0 })
    expect(h.triggered).toEqual(['/api/sessions/a/site-data/monthly'])
  })

  it("from the 5th, auto-drafts and runs last month's report once captured", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-06T09:00:00Z'))
    const body = await (await call('Bearer sekret')).json()
    expect(body.drafted).toBe(1)
    expect(h.triggered).toContain('/api/visibility-reports/rep-1/run')
  })

  it('re-runs a stuck auto-draft instead of drafting a duplicate', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-06T09:00:00Z'))
    h.existing = [{ id: 'old-1', status: 'queued', attempts: 0, created_at: '2026-12-05T09:00:00Z' }]
    const body = await (await call('Bearer sekret')).json()
    expect(body).toMatchObject({ drafted: 0, rescued: 1 })
    expect(h.triggered).toContain('/api/visibility-reports/old-1/run')
  })
})
