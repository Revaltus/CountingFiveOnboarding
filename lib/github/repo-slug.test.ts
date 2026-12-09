import { describe, expect, it } from 'vitest'
import { normalizeRepoInput } from './repo-slug'

describe('normalizeRepoInput', () => {
  it.each([
    ['revaltus/korbey-lague-pllp.git', 'revaltus/korbey-lague-pllp'],
    ['  revaltus/site  ', 'revaltus/site'],
    ['https://github.com/revaltus/site', 'revaltus/site'],
    ['https://github.com/revaltus/site.git', 'revaltus/site'],
    ['https://www.github.com/revaltus/site/', 'revaltus/site'],
    ['github.com/revaltus/site', 'revaltus/site'],
    ['git@github.com:revaltus/site.git', 'revaltus/site'],
    ['https://github.com/revaltus/site?tab=readme', 'revaltus/site'],
    ['acme-site', 'acme-site'],
    ['acme-site.git', 'acme-site'],
    ['', ''],
  ])('%s → %s', (input, expected) => {
    expect(normalizeRepoInput(input)).toBe(expected)
  })

  it('keeps a dot inside the name', () => {
    expect(normalizeRepoInput('org/site.v2')).toBe('org/site.v2')
  })

  it('leaves deeper URLs for the slug validator to reject', () => {
    expect(normalizeRepoInput('https://github.com/org/site/tree/main')).toBe('org/site/tree/main')
  })
})
