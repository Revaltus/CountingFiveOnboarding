import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  job: null as Record<string, unknown> | null,
  updates: 0,
  drafts: [] as unknown[],
  removed: null as string[] | null,
}))

vi.mock('@/lib/auth/access', () => ({
  requireContentJobAccess: vi.fn(async () => ({ user: { id: 'u' }, sessionId: 'sess-1' })),
}))
vi.mock('@/lib/mbp/impact-review', () => ({ reviewContentForMbpImpact: vi.fn() }))
vi.mock('@/lib/content/research-pipeline', () => ({ runResearchPipeline: vi.fn() }))
vi.mock('@/lib/session/schema-cas', () => ({
  updateSessionWithCas: vi.fn(async (_sb: unknown, _id: string, compute: (row: unknown) => { update?: { schema_data: { _meta?: { removed_pages?: string[] } } } }) => {
    const out = compute({ schema_data: { proposed_sitemap: [] } })
    h.removed = out.update?.schema_data._meta?.removed_pages ?? null
  }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: h.job }) }) }),
      update: (patch: Record<string, unknown>) => {
        h.updates++
        if ('draft_sitemap' in patch && !('confirmed_sitemap' in patch)) h.drafts.push(patch.draft_sitemap)
        // The confirm's fenced write matches zero rows → the route's 409
        // "confirmed concurrently" path: proof it got PAST the brand gate.
        return {
          eq: () => ({
            eq: () => ({ select: async () => ({ data: [], error: null }) }),
            lte: async () => ({ error: null }),
          }),
        }
      },
    }),
  }),
}))

import { POST, PUT } from './route'
import { DESIGN_SYSTEM_REQUIRED_FOR_SITEMAP } from '@/lib/content/brand-gate'

const PALETTE = Object.fromEntries(
  ['primary', 'secondary', 'complementary', 'action', 'nearBlack', 'nearWhite'].map((r) => [r, { hex: '#123456', name: r }]),
)
const TOKENS = { typePairing: { id: 'x', headingFont: 'Inter', bodyFont: 'Inter', label: 'Inter' } }
const params = Promise.resolve({ id: '11111111-1111-1111-1111-111111111111' })
const confirm = () =>
  POST(
    new Request('http://test', { method: 'POST', body: JSON.stringify({ pages: [{ url: '/', title: 'Home' }] }) }),
    { params },
  )

beforeEach(() => {
  h.updates = 0
  h.drafts = []
  h.removed = null
})

describe('PUT /api/content-jobs/[id]/sitemap — draft autosave', () => {
  const save = (pages: unknown) =>
    PUT(new Request('http://test', { method: 'PUT', body: JSON.stringify({ pages }) }), { params })

  it('saves a normalized draft and records removed pages without confirming', async () => {
    h.job = {
      phase: 2, session_id: 's', confirmed_sitemap: null,
      draft_sitemap: [
        { url: '/services', title: 'Services', status: 'new', parent: '/' },
        { url: '/what-we-do/tax', title: 'Tax', status: 'update', parent: '/services' },
        { url: '/services/payroll', title: 'Payroll', status: 'new', parent: '/services' },
      ],
    }
    const res = await save([
      { url: '/services', title: 'Services', status: 'new', parent: '/' },
      { url: '/what-we-do/tax', title: 'Tax', status: 'update', parent: '/services' },
    ])
    expect(res.status).toBe(200)
    expect(h.drafts).toHaveLength(1)
    expect((h.drafts[0] as Array<{ url: string }>)[1].url).toBe('/services/tax')
    expect(h.removed).toEqual(['/services/payroll'])
  })

  it('refuses once the job is past the sitemap step', async () => {
    h.job = { phase: 3, session_id: 's', confirmed_sitemap: [], draft_sitemap: null }
    const res = await save([{ url: '/', title: 'Home' }])
    expect(res.status).toBe(409)
    expect(h.drafts).toHaveLength(0)
  })

  it('rejects an empty page list', async () => {
    h.job = { phase: 2, session_id: 's', confirmed_sitemap: null, draft_sitemap: null }
    expect((await save([])).status).toBe(400)
  })
})

describe('POST /api/content-jobs/[id]/sitemap — Design System gate', () => {
  it('refuses (409) to confirm a sitemap before the Design System is locked', async () => {
    h.job = { phase: 1, updated_at: 't', palette: null, design_tokens: null }
    const res = await confirm()
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toBe(DESIGN_SYSTEM_REQUIRED_FOR_SITEMAP)
    expect(h.updates).toBe(0)
  })

  it('passes the gate once palette + tokens are locked', async () => {
    h.job = { phase: 2, updated_at: 't', palette: PALETTE, design_tokens: TOKENS }
    const res = await confirm()
    expect(((await res.json()) as { error: string }).error).toMatch(/confirmed concurrently/)
    expect(h.updates).toBe(1)
  })
})
