import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const h = vi.hoisted(() => ({
  ctx: null as unknown,
  existing: null as { id: string } | null,
  inserted: null as Record<string, unknown> | null,
  insertError: null as { code?: string } | null,
  fetchError: null as Error | null,
  afterCalls: 0,
  drafted: [] as string[],
}))

vi.mock('next/server', async (orig) => {
  const actual = await orig<typeof import('next/server')>()
  return {
    ...actual,
    after: (fn: () => unknown) => {
      h.afterCalls += 1
      void fn()
    },
  }
})

vi.mock('../../_helpers', () => ({ resolveEditContext: vi.fn(async () => h.ctx) }))

vi.mock('@/lib/content/resource-draft-generator', () => ({
  generateResourceDraft: vi.fn(async (ideaId: string) => {
    h.drafted.push(ideaId)
    return { status: 'complete' }
  }),
}))

vi.mock('@/lib/content/source-article', async (orig) => {
  const actual = await orig<typeof import('@/lib/content/source-article')>()
  return {
    ...actual,
    fetchSourceArticle: vi.fn(async (url: string) => {
      if (h.fetchError) throw h.fetchError
      return {
        url,
        title: 'Year-End Tax Moves',
        excerpt: 'Five moves.',
        markdown: 'body',
        headings: [],
        publishedDate: '2024-01-02',
      }
    }),
  }
})

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        neq: () => builder,
        insert: (row: Record<string, unknown>) => {
          h.inserted = row
          return builder
        },
        maybeSingle: async () => ({ data: h.existing }),
        single: async () => {
          if (table === 'sessions') return { data: { website_url: 'https://firm.com' } }
          if (h.insertError) return { data: null, error: h.insertError }
          return { data: { id: 'idea-new' }, error: null }
        },
      }
      return builder
    },
  }),
}))

import { POST } from './route'
import { SourceArticleError } from '@/lib/content/source-article'

const params = Promise.resolve({ id: '11111111-1111-1111-1111-111111111111' })
const post = (body: unknown) =>
  POST(new Request('http://test', { method: 'POST', body: JSON.stringify(body) }), { params })

const ctxFor = (user: { isAdmin: boolean; capabilities: string[] }) => ({
  jobId: 'job-1',
  sessionId: 'sess-1',
  user: { id: 'u', ...user },
})

beforeEach(() => {
  h.ctx = ctxFor({ isAdmin: true, capabilities: [] })
  h.existing = null
  h.inserted = null
  h.insertError = null
  h.fetchError = null
  h.afterCalls = 0
  h.drafted = []
})

describe('POST /api/edit/[id]/resources/republish', () => {
  it('passes through the edit-context gate response (401/403)', async () => {
    h.ctx = NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    expect((await post({ url: 'https://firm.com/blog/a' })).status).toBe(401)
  })

  it.each([['editor'], ['owner']])('403s a member with only the %s capability', async (cap) => {
    h.ctx = ctxFor({ isAdmin: false, capabilities: [cap] })
    expect((await post({ url: 'https://firm.com/blog/a' })).status).toBe(403)
    expect(h.inserted).toBeNull()
  })

  it('400s an invalid URL', async () => {
    expect((await post({ url: 'javascript:alert(1)' })).status).toBe(400)
  })

  it('409s a source already in the list', async () => {
    h.existing = { id: 'idea-old' }
    const res = await post({ url: 'https://firm.com/blog/a' })
    expect(res.status).toBe(409)
    expect(h.inserted).toBeNull()
  })

  it('422s with the operator message when the page cannot be read', async () => {
    h.fetchError = new SourceArticleError("That URL can't be fetched — check it's a public web address.")
    const res = await post({ url: 'https://10.0.0.1/x' })
    expect(res.status).toBe(422)
    expect(((await res.json()) as { error: string }).error).toMatch(/can't be fetched/)
  })

  it('creates an own-site idea that keeps the date and starts the draft', async () => {
    h.ctx = ctxFor({ isAdmin: false, capabilities: ['manager'] })
    const res = await post({ url: 'https://www.firm.com/blog/a', keepDate: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ideaId: 'idea-new', mode: 'own_site', title: 'Year-End Tax Moves' })
    expect(h.inserted).toMatchObject({
      source_url: 'https://www.firm.com/blog/a',
      source_mode: 'own_site',
      keep_source_date: true,
      status: 'approved',
      external_links: [],
    })
    expect(h.afterCalls).toBe(1)
    expect(h.drafted).toEqual(['idea-new'])
  })

  it('creates a third-party idea citing the source and never keeps its date', async () => {
    const res = await post({ url: 'https://news.example.org/a', keepDate: true })
    expect(res.status).toBe(200)
    expect(h.inserted).toMatchObject({
      source_mode: 'third_party',
      keep_source_date: false,
      external_links: [{ url: 'https://news.example.org/a', title: 'Year-End Tax Moves' }],
    })
  })

  it('409s on the unique-index race', async () => {
    h.insertError = { code: '23505' }
    expect((await post({ url: 'https://firm.com/blog/a' })).status).toBe(409)
  })
})
