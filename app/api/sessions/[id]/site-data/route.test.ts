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
vi.mock('@/lib/site-data/store', () => ({
  MAX_BASELINE_ATTEMPTS: 3,
  ensureConnection: vi.fn(async () => h.row),
  getConnection: vi.fn(async () => h.row),
  baselineSources: vi.fn(async () => h.existing),
  claimBaseline: vi.fn(async () => h.claim),
  loadBaselines: vi.fn(async () => []),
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

import { GET } from './route'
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
  vi.mocked(runBaseline).mockClear()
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
