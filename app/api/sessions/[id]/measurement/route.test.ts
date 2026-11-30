import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const SESSION = '11111111-1111-4111-8111-111111111111'

const h = vi.hoisted(() => ({
  gate: null as null | { status: number },
  published: true,
  pushFails: false,
  saved: [] as unknown[],
  pushed: 0,
}))

vi.mock('@/lib/auth/access', () => ({
  requireOnboardingSessionAccess: vi.fn(async () =>
    h.gate
      ? NextResponse.json({ error: 'x' }, { status: h.gate.status })
      : { user: { id: 'admin-1', email: 'a@x.com', name: 'A', isAdmin: true, capabilities: [] } }
  ),
}))

vi.mock('@/lib/content/measurement-settings', async () => {
  const { MeasurementSettingsSchema } = await import('@/lib/content/measurement-file')
  return {
    loadMeasurement: vi.fn(async () => ({
      settings: { ...MeasurementSettingsSchema.parse({}), indexNowKey: 'a'.repeat(32) },
      checklist: {},
      exists: true,
      githubRepo: 'Revaltus/site',
      published: h.published,
    })),
    measurementRepoState: vi.fn(async () => 'pending-publish'),
    saveMeasurementSettings: vi.fn(async (_id: string, input: unknown) => {
      const parsed = MeasurementSettingsSchema.parse(input)
      h.saved.push(parsed)
      return { ...parsed, indexNowKey: 'a'.repeat(32) }
    }),
    pushMeasurementToRepo: vi.fn(async () => {
      if (h.pushFails) throw new Error('GitHub said: secret internals')
      h.pushed++
    }),
    setChecklistItem: vi.fn(async (_id: string, key: string, done: boolean) =>
      done ? { [key]: { at: '2026-11-30T00:00:00.000Z', by: 'a@x.com' } } : {}
    ),
  }
})

import { GET, PATCH, PUT } from './route'

const ctx = (id = SESSION) => ({ params: Promise.resolve({ id }) })
const put = (body: unknown, id?: string) =>
  PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }), ctx(id))
const patch = (body: unknown) => PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) }), ctx())

describe('/api/sessions/[id]/measurement', () => {
  beforeEach(() => {
    h.gate = null
    h.published = true
    h.pushFails = false
    h.saved = []
    h.pushed = 0
  })

  it.each([401, 403])('passes the gate status through (%i)', async (status) => {
    h.gate = { status }
    expect((await GET(new Request('http://x'), ctx())).status).toBe(status)
    expect((await put({})).status).toBe(status)
    expect((await patch({ key: 'ga4_retention', done: true })).status).toBe(status)
  })

  it('rejects a non-uuid id before touching anything', async () => {
    expect((await put({}, '123')).status).toBe(400)
  })

  it('400s bad ids with a field-specific message', async () => {
    const res = await put({ ga4MeasurementId: 'UA-1234' })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/^ga4MeasurementId: GA4 measurement IDs/)
    expect(h.saved).toHaveLength(0)
  })

  it('saves and pushes to the draft for a published client', async () => {
    const res = await put({ ga4MeasurementId: 'G-ABC1234' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ published: true, pushed: true, repoState: 'pending-publish' })
    expect(h.pushed).toBe(1)
  })

  it('pushes to the draft as soon as the client has a repo, even before publish', async () => {
    h.published = false
    const body = await (await put({})).json()
    expect(body).toMatchObject({ published: false, pushed: true })
    expect(h.pushed).toBe(1)
  })

  it('reports a push failure without leaking the GitHub error', async () => {
    h.pushFails = true
    const body = await (await put({})).json()
    expect(body.pushed).toBe(false)
    expect(body.pushError).not.toMatch(/secret internals/)
  })

  it('validates checklist patches', async () => {
    expect((await patch({ key: 'nope', done: true })).status).toBe(400)
    expect((await patch({ key: 'ga4_retention', done: 'yes' })).status).toBe(400)
    const res = await patch({ key: 'ga4_retention', done: true })
    expect(res.status).toBe(200)
    expect((await res.json()).checklist.ga4_retention.by).toBe('a@x.com')
  })
})
