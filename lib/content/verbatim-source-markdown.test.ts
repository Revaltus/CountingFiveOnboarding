import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/mbp/generate-json', () => ({ generateMbpJson: vi.fn(async () => ({ meta_title: 'T', meta_description: 'D' })) }))
const { readSnapshot } = vi.hoisted(() => ({ readSnapshot: vi.fn() }))
vi.mock('@/lib/onboarding/page-snapshot', () => ({ readSnapshot }))

import { generateVerbatimPage } from './verbatim-page-generator'

describe('generateVerbatimPage with sourceMarkdown', () => {
  it('uses the given bio text and never reads a snapshot', async () => {
    const res = await generateVerbatimPage({
      supabase: {} as never,
      sessionId: 's',
      contentJobId: 'j',
      pageUrl: '/about/ann-lee',
      pageTitle: 'Ann Lee',
      snapshotPath: null,
      sourceMarkdown: 'Ann has advised manufacturers for twenty years.',
      websiteUrl: 'https://firm.com',
      schema: {},
      sitemapUrls: ['/about', '/about/ann-lee'],
      targetKeyword: 'Ann Lee',
      secondaryKeywords: [],
    })
    expect(readSnapshot).not.toHaveBeenCalled()
    expect(res.content).toContain('Ann has advised manufacturers for twenty years.')
    expect(res.content.startsWith('<!-- block: content-prose -->\n## Ann Lee')).toBe(true)
  })
})
