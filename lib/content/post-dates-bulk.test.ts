import { describe, expect, it } from 'vitest'
import { validateFrontmatterYaml } from '@/lib/editor/frontmatter-yaml'
import { dropScheduledPosts, setPostDate } from './post-dates-bulk'

const POST = '---\ntitle: Tax tips\ndate: 2026-01-01\ntags: [a, b]\n---\n\nBody\n'

describe('setPostDate', () => {
  it('replaces an existing date, leaving other lines alone', () => {
    expect(setPostDate(POST, '2026-03-05')).toBe(POST.replace('2026-01-01', '2026-03-05'))
  })

  it('inserts a missing date after the title', () => {
    const out = setPostDate('---\ntitle: Hi\ntags: [a]\n---\nBody\n', '2026-03-05')
    expect(out).toBe('---\ntitle: Hi\ndate: 2026-03-05\ntags: [a]\n---\nBody\n')
  })

  it('inserts at the top when there is no title', () => {
    expect(setPostDate('---\ntags: [a]\n---\nBody\n', '2026-03-05')).toBe('---\ndate: 2026-03-05\ntags: [a]\n---\nBody\n')
  })

  it('produces valid frontmatter', () => {
    expect(validateFrontmatterYaml(setPostDate(POST, '2026-03-05'))).toBeNull()
    expect(validateFrontmatterYaml(setPostDate('---\ntitle: Hi\n---\nBody\n', '2026-03-05'))).toBeNull()
  })

  it('ignores a date: line in the body', () => {
    const doc = '---\ntitle: Hi\n---\ndate: 2020-01-01\n'
    expect(setPostDate(doc, '2026-03-05')).toBe('---\ntitle: Hi\ndate: 2026-03-05\n---\ndate: 2020-01-01\n')
  })

  it('only treats a line that is exactly --- as the closing fence', () => {
    const doc = '---\ntitle: Hi\n----\nnote: ---text\n---\nBody\n'
    expect(setPostDate(doc, '2026-03-05')).toBe('---\ntitle: Hi\ndate: 2026-03-05\n----\nnote: ---text\n---\nBody\n')
  })

  it('handles a closing fence at end of string and CRLF', () => {
    expect(setPostDate('---\ntitle: Hi\n---', '2026-03-05')).toBe('---\ntitle: Hi\ndate: 2026-03-05\n---')
    expect(setPostDate('---\r\ntitle: Hi\r\n---\r\nB', '2026-03-05')).toBe('---\r\ntitle: Hi\r\ndate: 2026-03-05\r\n---\r\nB')
  })
})

describe('dropScheduledPosts', () => {
  it('drops future-dated posts, keeps live, undated and page changes', () => {
    const changes = [{ path: 'content/posts/a.md' }, { path: 'content/posts/b.md' }, { path: 'content/posts/c.md' }, { path: 'content/pages/x.md' }]
    const dates = new Map([['content/posts/a.md', '2026-12-10'], ['content/posts/b.md', '2026-12-01']])
    expect(dropScheduledPosts(changes, dates, '2026-12-02').map((c) => c.path)).toEqual([
      'content/posts/b.md',
      'content/posts/c.md',
      'content/pages/x.md',
    ])
  })
})
