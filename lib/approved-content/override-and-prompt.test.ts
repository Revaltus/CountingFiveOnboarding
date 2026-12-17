import { describe, expect, it } from 'vitest'
import { approvedRefOf, detectLockOverrides } from './lock-override'
import { scopeDetailForViewer } from './detail'
import { buildApprovedSourceBlock, linksInMarkdown, withProtectedSpans } from './prompt'
import { normalizeLockValue } from './facts'
import { batchIdeaFieldsFromRow } from '@/lib/content/blog-batch-targets'
import { buildPostMarkdown } from '@/lib/content/post-markdown'
import type { ArticleLock } from './types'

const ID = '0f6b6f0e-8c1a-4c55-9d3e-5a1b2c3d4e5f'
const fact = (t: string): ArticleLock => ({ lockType: 'fact', kind: 'currency', exactText: t, normalizedValue: normalizeLockValue(t, 'currency'), contextAnchor: null })

describe('approvedRefOf', () => {
  it('reads the article id and version from front matter', () => {
    expect(approvedRefOf(`---\ntitle: X\napproved_article_id: ${ID}\napproved_version: 3\n---\nBody`)).toEqual({ articleId: ID, version: 3 })
  })
  it('is null for ordinary posts and malformed values', () => {
    expect(approvedRefOf('---\ntitle: X\n---\nBody')).toBeNull()
    expect(approvedRefOf(`---\napproved_article_id: nope\napproved_version: 1\n---\n`)).toBeNull()
  })
})

describe('detectLockOverrides', () => {
  it('reports a changed locked value with the replacement number', () => {
    const prev = 'Intro. The 2026 limit is $6,500 for each filer. Outro.'
    const next = 'Intro. The 2026 limit is $7,000 for each filer. Outro.'
    const [o, ...rest] = detectLockOverrides(prev, next, [fact('$6,500')])
    expect(rest).toEqual([])
    expect(o.oldValue).toBe('$6,500')
    expect(o.newValues).toEqual(['$7,000'])
    expect(o.newPassage).toContain('$7,000')
  })
  it('reports a deleted fact with no passage', () => {
    const [o] = detectLockOverrides('Alpha beta. The cap is $6,500 today.', 'Alpha beta.', [fact('$6,500')])
    expect(o.newPassage).toBeNull()
  })
  it('ignores edits that keep the value and locks the post never had', () => {
    expect(detectLockOverrides('Cap is $6,500.', 'The cap remains 6500 dollars.', [fact('$6,500')])).toEqual([])
    expect(detectLockOverrides('No number here.', 'Still none.', [fact('$6,500')])).toEqual([])
  })
})

describe('prompt helpers', () => {
  it('lists locks and the attribution line in the source block', () => {
    const block = buildApprovedSourceBlock({
      articleId: ID, version: 2, title: 'T', body: 'Body text', authorName: 'Dr. Expert', attribution: true,
      locks: [fact('$6,500'), { lockType: 'section', kind: 'legal', exactText: 'Not tax advice.', normalizedValue: null, contextAnchor: null }],
    })
    expect(block).toContain('- $6,500')
    expect(block).toContain('Not tax advice.')
    expect(block).toContain('*Contributed by Dr. Expert.*')
  })
  it('protects locked passages from a transform', () => {
    const out = withProtectedSpans('Keep — this. Change — that.', ['Keep — this.'], (t) => t.replace(/—/g, ','))
    expect(out).toBe('Keep — this. Change , that.')
  })

  it('does not mask a short lock inside a cited URL', () => {
    const body = 'In 2026 rates rose. See [IRS](https://www.irs.gov/newsroom/2026-tax-changes) and https://x.com/2026.'
    const seen: string[] = []
    const out = withProtectedSpans(body, ['2026'], (t) => {
      seen.push(t)
      return t
    })
    expect(out).toBe(body)
    expect(seen[0]).toContain('https://www.irs.gov/newsroom/2026-tax-changes')
    expect(seen[0]).toContain('https://x.com/2026')
    expect(seen[0].startsWith('In 2026')).toBe(false)
  })

  it('still protects a lock that is itself a bare URL', () => {
    const url = 'https://irs.gov/a—b'
    const out = withProtectedSpans(`See ${url} — now.`, [url], (t) => t.replace(/—/g, ','))
    expect(out).toBe(`See ${url} , now.`)
  })

  it('still protects a locked passage that contains a link', () => {
    const passage = 'Rates — per [IRS](https://irs.gov/a) — rose.'
    const out = withProtectedSpans(`Intro — here. ${passage}`, [passage], (t) => t.replace(/—/g, ','))
    expect(out).toBe(`Intro , here. ${passage}`)
  })
  it('finds external links', () => {
    expect(linksInMarkdown('See [IRS](https://irs.gov/x) and [home](/about) and [IRS](https://irs.gov/x).')).toEqual(['https://irs.gov/x'])
  })
})

describe('approved fields through batch + post', () => {
  it('rebuilds the approved pin from a batch row', () => {
    const f = batchIdeaFieldsFromRow({
      title: 'T', angle: null, target_keyword: null, secondary_keywords: ['a', 1], rationale: null,
      content_type: 'thought-leadership', industry: 'tax-accounting',
      approved_article_id: ID, approved_version: 4, approved_attribution: true,
    })
    expect(f.approved).toEqual({ articleId: ID, version: 4, attribution: true })
    expect(f.secondaryKeywords).toEqual(['a'])
  })
  it('writes the pin into post front matter', () => {
    const md = buildPostMarkdown({
      fm: { title: 'T', excerpt: '', meta_title: '', meta_description: '', target_keyword: '', secondary_keywords: [], answer_block: '', schema_markup: 'Article', tags: [], image_alt: null },
      body: 'Body', slug: 't', date: '2026-12-17', contentType: 'thought-leadership', author: null,
      canonicalUrl: 'https://x.com/resources/t', heroImage: null, approved: { articleId: ID, version: 4 },
    })
    expect(approvedRefOf(md)).toEqual({ articleId: ID, version: 4 })
  })
})

describe('scopeDetailForViewer', () => {
  const base = {
    id: 'a', title: 'T', status: 'draft' as const, source: 'promoted' as const, authorName: null, approvedAuthorName: null, currentVersion: 1,
    approvedVersion: null, reviewBy: null, needsReview: false, tags: [], updatedAt: '', leakCount: 1,
    summary: null, factsAsOf: null, sourceRef: { sessionId: 's1', resourceIdeaId: 'r', path: 'p' }, createdBy: null, body: '',
    versions: [], locks: [], leakMatches: [{ term: 'Firm', category: 'firm' as const, excerpt: 'Firm' }],
    events: [
      { id: 'e1', version: 1, actor: null, actorName: null, action: 'created', detail: { sourceRef: 'x' }, sessionId: null, createdAt: '' },
      { id: 'e2', version: 1, actor: null, actorName: null, action: 'lock_override', detail: { oldValue: '1' }, sessionId: 's2', createdAt: '' },
    ],
    copies: [
      { resourceIdeaId: 'r1', sessionId: 's1', firmName: 'A', version: 1, slug: null, draftStatus: null, draftError: null, check: null, batchId: null, updatedAt: '' },
      { resourceIdeaId: 'r2', sessionId: 's2', firmName: 'B', version: 1, slug: null, draftStatus: null, draftError: null, check: null, batchId: null, updatedAt: '' },
    ],
  }
  it('hides every client detail from a reviewer-only viewer', () => {
    const d = scopeDetailForViewer(base, { isManager: false, accessibleSessionIds: [] })
    expect(d.copies).toEqual([])
    expect(d.sourceRef).toBeNull()
    expect(d.leakMatches).toEqual([])
    expect(d.events.every((e) => JSON.stringify(e.detail) === '{}')).toBe(true)
  })
  it('shows a manager only their own clients', () => {
    const d = scopeDetailForViewer(base, { isManager: true, accessibleSessionIds: ['s1'] })
    expect(d.copies.map((c) => c.sessionId)).toEqual(['s1'])
    expect(d.sourceRef).not.toBeNull()
    expect(d.events[1].detail).toEqual({})
  })
})
