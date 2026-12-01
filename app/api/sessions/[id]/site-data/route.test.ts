import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const SESSION = '11111111-1111-4111-8111-111111111111'

const h = vi.hoisted(() => ({
  gate: null as null | { status: number },
  row: null as null | Record<string, unknown>,
  existing: [] as string[],
  claim: { claimed: true, row: {} } as { claimed: boolean; row?: Record<string, unknown>; reason?: string },
  afterFns: [] as Array<() => unknown>,
  checks: 0,
  updates: [] as Array<Record<string, unknown>>,
  cron: false,
}))

vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => {
    h.afterFns.push(fn)
  },
}))
vi.mock('@/lib/auth/access', () => ({
  requireOnboardingSessionAccess: vi.fn(async () =>
    h.gate ? NextResponse.json({ error: 'x' }, { status: h.gate.status }) : { user: { id: 'u', isAdmin: true, capabilities: [] } }
  ),
}))
vi.mock('@/lib/site-data/store', async () => ({
  MAX_BASELINE_ATTEMPTS: 3,
  ensureConnection: vi.fn(async () => h.row),
  getConnection: vi.fn(async () => h.row),
  baselineSources: vi.fn(async () => h.existing),
  claimBaseline: vi.fn(async () => h.claim),
  loadBaselines: vi.fn(async () => []),
  monthlyKeys: vi.fn(async () => new Set(['gsc:2026-10', 'gsc:2026-11'])),
  coverageOf: (await vi.importActual<typeof import('@/lib/site-data/store')>('@/lib/site-data/store')).coverageOf,
  updateConnection: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
    h.updates.push(patch)
  }),
}))
vi.mock('@/lib/auth/cron-bearer', () => ({ isCronBearer: () => h.cron }))
vi.mock('@/lib/site-data/run-monthly', () => ({
  captureMissingMonths: vi.fn(async () => ({ status: 'done', captured: [], failed: [], remaining: 0 })),
}))
vi.mock('@/lib/site-data/run-baseline', async () => {
  const real = await vi.importActual<typeof import('@/lib/site-data/run-baseline')>('@/lib/site-data/run-baseline')
  return { pendingSources: real.pendingSources, runBaseline: vi.fn(async () => undefined) }
})
vi.mock('@/lib/site-data/check', () => ({
  runAccessCheck: vi.fn(async () => {
    h.checks++
  }),
}))

import { GET, PATCH } from './route'
import { POST as MONTHLY } from './monthly/route'
import { captureMissingMonths } from '@/lib/site-data/run-monthly'
import { POST as CHECK } from './check/route'
import { POST as BASELINE } from './baseline/route'
import { runBaseline } from '@/lib/site-data/run-baseline'

const ctx = (id = SESSION) => ({ params: Promise.resolve({ id }) })
const req = () => new Request('http://x', { method: 'POST' })

beforeEach(() => {
  h.gate = null
  h.row = { gsc_status: 'ok', gsc_property: 'sc-domain:firm.com', ga4_status: 'unchecked', bing_status: 'unchecked' }
  h.existing = []
  h.claim = { claimed: true, row: h.row }
  h.afterFns = []
  h.checks = 0
  h.updates = []
  h.cron = false
  vi.mocked(runBaseline).mockClear()
  vi.mocked(captureMissingMonths).mockClear()
})

describe('site-data routes', () => {
  it.each([401, 403])('pass the gate status through (%i)', async (status) => {
    h.gate = { status }
    expect((await GET(new Request('http://x'), ctx())).status).toBe(status)
    expect((await CHECK(req(), ctx())).status).toBe(status)
    expect((await BASELINE(req(), ctx())).status).toBe(status)
    expect(h.checks).toBe(0)
  })

  it('400s a non-uuid id', async () => {
    expect((await BASELINE(req(), ctx('42'))).status).toBe(400)
  })

  it('GET returns headline summaries, never raw snapshots', async () => {
    const body = await (await GET(new Request('http://x'), ctx())).json()
    expect(body).toHaveProperty('connection')
    expect(body).toHaveProperty('baselines')
    expect(body).not.toHaveProperty('snapshots')
  })

  it('check runs discovery', async () => {
    expect((await CHECK(req(), ctx())).status).toBe(200)
    expect(h.checks).toBe(1)
  })

  it('baseline: 409 when nothing is pending', async () => {
    h.existing = ['gsc']
    expect((await BASELINE(req(), ctx())).status).toBe(409)
  })

  it('baseline: claims, then runs the worker after the response', async () => {
    const res = await BASELINE(req(), ctx())
    expect(await res.json()).toEqual({ status: 'started' })
    expect(runBaseline).not.toHaveBeenCalled()
    await h.afterFns[0]()
    expect(runBaseline).toHaveBeenCalledWith(SESSION, h.row)
  })

  it('baseline: a concurrent claim is skipped; the attempts cap 409s', async () => {
    h.claim = { claimed: false, reason: 'busy' }
    expect(await (await BASELINE(req(), ctx())).json()).toEqual({ status: 'skipped' })
    h.claim = { claimed: false, reason: 'attempts' }
    expect((await BASELINE(req(), ctx())).status).toBe(409)
    expect(h.afterFns).toHaveLength(0)
  })
})

describe('launch date + monthly capture', () => {
  const patch = (body: unknown, id = SESSION) =>
    PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }), ctx(id))

  it('GET reports months captured per source', async () => {
    const body = await (await GET(new Request('http://x'), ctx())).json()
    expect(body.months.gsc).toEqual({ count: 2, first: '2026-10', last: '2026-11' })
    expect(body.months.ga4.count).toBe(0)
  })

  it('PATCH saves or clears a valid launch date only', async () => {
    expect((await patch({ launchDate: '2026-08-18' })).status).toBe(200)
    expect((await patch({ launchDate: null })).status).toBe(200)
    expect(h.updates).toEqual([{ launch_date: '2026-08-18' }, { launch_date: null }])
    for (const bad of [{ launchDate: '08/18/2026' }, { launchDate: '2026-13-45' }, {}, null]) {
      expect((await patch(bad)).status).toBe(400)
    }
    h.gate = { status: 403 }
    expect((await patch({ launchDate: '2026-08-18' })).status).toBe(403)
    expect(h.updates).toHaveLength(2)
  })

  it('monthly: staff path goes through the gate', async () => {
    h.gate = { status: 403 }
    expect((await MONTHLY(req(), ctx())).status).toBe(403)
    expect(h.afterFns).toHaveLength(0)
  })

  it('monthly: the cron bearer skips the user gate but still checks the id', async () => {
    h.cron = true
    h.gate = { status: 401 }
    expect((await MONTHLY(req(), ctx('42'))).status).toBe(400)
    const res = await MONTHLY(req(), ctx())
    expect(res.status).toBe(202)
    await h.afterFns[0]()
    expect(captureMissingMonths).toHaveBeenCalledWith(SESSION, expect.objectContaining({ deadline: expect.any(Number) }))
  })
})
