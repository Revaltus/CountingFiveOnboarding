import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }))

import { loadApprovedSource } from './store'

type Rows = { article: { status: string; approved_version: number | null }; retiredThrough: number | null }

// Minimal stand-in for the Supabase query builder: every chain resolves to the
// row(s) for its table.
function fakeClient(rows: Rows) {
  return {
    from(table: string) {
      const data =
        table === 'approved_articles'
          ? rows.article
          : table === 'approved_article_versions'
            ? { title: 'T', body_md: 'Body', author_name: 'Jane' }
            : table === 'approved_article_events'
              ? rows.retiredThrough === null ? null : { version: rows.retiredThrough }
              : []
      const builder: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit']) builder[m] = () => builder
      builder.maybeSingle = async () => ({ data, error: null })
      builder.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null })
      return builder
    },
  } as unknown as Parameters<typeof loadApprovedSource>[0]
}

describe('loadApprovedSource recall rules', () => {
  it('drafts from the approved version', async () => {
    const src = await loadApprovedSource(fakeClient({ article: { status: 'approved', approved_version: 2 }, retiredThrough: null }), 'a', 2, true)
    expect(src).toMatchObject({ version: 2, authorName: 'Jane' })
  })

  it('refuses a restored article that is not approved again', async () => {
    await expect(
      loadApprovedSource(fakeClient({ article: { status: 'draft', approved_version: null }, retiredThrough: 1 }), 'a', 1, false),
    ).rejects.toThrow(/recalled/)
  })

  it('keeps a recalled version recalled after a newer version is approved', async () => {
    await expect(
      loadApprovedSource(fakeClient({ article: { status: 'approved', approved_version: 2 }, retiredThrough: 1 }), 'a', 1, false),
    ).rejects.toThrow(/recalled/)
  })

  it('allows a recalled version that was approved again', async () => {
    const src = await loadApprovedSource(fakeClient({ article: { status: 'approved', approved_version: 1 }, retiredThrough: 1 }), 'a', 1, false)
    expect(src.version).toBe(1)
  })

  it('still drafts an older approved version that was never recalled', async () => {
    const src = await loadApprovedSource(fakeClient({ article: { status: 'in_review', approved_version: 3 }, retiredThrough: null }), 'a', 2, false)
    expect(src.version).toBe(2)
  })
})
