import { describe, expect, it } from 'vitest'
import {
  applyChangesToLastmod,
  contentPathToUrlPath,
  parseLastmodFile,
  serializeLastmodFile,
} from './lastmod-manifest'

const NOW = new Date('2026-11-30T12:00:00.000Z')
const OLD = '2026-01-01T00:00:00.000Z'

describe('applyChangesToLastmod', () => {
  const current = { version: 1 as const, files: { 'content/pages/about.md': OLD, 'content/pages/gone.md': OLD } }

  it('stamps added/modified pages and posts, drops removed ones', () => {
    const next = applyChangesToLastmod(
      current,
      [
        { path: 'content/pages/services--tax.md', status: 'modified' },
        { path: 'content/posts/new-post.md', status: 'added' },
        { path: 'content/pages/gone.md', status: 'removed' },
      ],
      NOW
    )
    expect(next?.files).toEqual({
      'content/pages/about.md': OLD,
      'content/pages/services--tax.md': NOW.toISOString(),
      'content/posts/new-post.md': NOW.toISOString(),
    })
  })

  it('moves the entry on a rename', () => {
    const next = applyChangesToLastmod(
      current,
      [{ path: 'content/pages/about-us.md', status: 'renamed', previousPath: 'content/pages/about.md' }],
      NOW
    )
    expect(next?.files['content/pages/about.md']).toBeUndefined()
    expect(next?.files['content/pages/about-us.md']).toBe(NOW.toISOString())
  })

  it('ignores non-content files (incl. itself) and returns null when nothing tracked changed', () => {
    expect(
      applyChangesToLastmod(
        current,
        [
          { path: 'content/lastmod.json', status: 'modified' },
          { path: 'content/measurement.json', status: 'added' },
          { path: 'content/nav.json', status: 'modified' },
          { path: 'content/pages/x.md', status: 'unchanged' },
        ],
        NOW
      )
    ).toBeNull()
  })
})

describe('parse/serialize', () => {
  it('drops invalid entries and round-trips sorted', () => {
    const parsed = parseLastmodFile(
      JSON.stringify({ version: 1, files: { 'content/pages/b.md': OLD, 'content/pages/a.md': OLD, 'x.md': OLD, 'content/pages/c.md': 'no' } })
    )
    expect(Object.keys(parsed.files)).toEqual(['content/pages/b.md', 'content/pages/a.md'])
    expect(serializeLastmodFile(parsed)).toBe(
      `{\n  "version": 1,\n  "files": {\n    "content/pages/a.md": "${OLD}",\n    "content/pages/b.md": "${OLD}"\n  }\n}\n`
    )
    expect(parseLastmodFile('junk').files).toEqual({})
    expect(parseLastmodFile(null).files).toEqual({})
  })
})

describe('contentPathToUrlPath', () => {
  it('maps pages and posts to public paths', () => {
    expect(contentPathToUrlPath('content/pages/home.md', '/resources')).toBe('/')
    expect(contentPathToUrlPath('content/pages/services--tax.md', '/resources')).toBe('/services/tax')
    expect(contentPathToUrlPath('content/posts/hello.md', '/insights/')).toBe('/insights/hello')
    expect(contentPathToUrlPath('content/nav.json', '/resources')).toBeNull()
  })
})
