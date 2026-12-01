import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ row: {} as Record<string, unknown>, outcome: null as unknown }))

vi.mock('@/lib/auth/access', () => ({
  requireOnboardingSessionAccess: vi.fn(async () => ({ user: { id: 'u' } })),
}))
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }))
vi.mock('@/lib/session/schema-cas', () => ({
  SessionNotFoundError: class extends Error {},
  updateSessionWithCas: vi.fn(async (_sb: unknown, _id: string, compute: (row: unknown) => unknown) => {
    h.outcome = compute(h.row)
  }),
}))

import { PUT } from './route'

const SID = '11111111-1111-1111-1111-111111111111'
const put = (body: unknown) =>
  PUT(new Request('http://test', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ id: SID }) })

beforeEach(() => {
  h.outcome = null
})

describe('PUT audit-review/draft', () => {
  it('stores the coerced draft under _meta', async () => {
    h.row = { schema_data: {} }
    const res = await put({ services: [{ name: 'Tax', pageTreatment: 'exclude' }], basedOn: null })
    expect(res.status).toBe(200)
    const out = h.outcome as { update: { schema_data: { _meta: { audit_review_draft: { services: unknown[] } } } } }
    expect(out.update.schema_data._meta.audit_review_draft.services).toEqual([{ name: 'Tax', pageTreatment: 'exclude' }])
  })

  it('skips a late autosave made before a newer submit', async () => {
    h.row = { schema_data: { _meta: { audit_review: { reviewedAt: '2026-12-01T10:00:00Z' } } } }
    await put({ services: [], basedOn: null })
    expect(h.outcome).toEqual({ skip: true, result: null })
  })

  it('rejects a non-UUID session id', async () => {
    const res = await PUT(new Request('http://test', { method: 'PUT', body: '{}' }), { params: Promise.resolve({ id: '12' }) })
    expect(res.status).toBe(400)
  })
})
