import { describe, expect, it } from 'vitest'
import { validateFrontmatterYaml } from '@/lib/editor/frontmatter-yaml'
import { setPostDate } from './post-dates-bulk'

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
})
