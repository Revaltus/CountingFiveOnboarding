import { describe, expect, it } from 'vitest'
import { validatePostDateEdit } from './post-date-guard'

const post = (date?: string) => `---\ntitle: T\n${date !== undefined ? `date: ${date}\n` : ''}---\nBody\n`
const base = { path: 'content/posts/a.md', prevContent: null, templateVersion: '2026.09.16', today: '2026-12-02' }

describe('validatePostDateEdit', () => {
  it('ignores non-post paths', () => {
    expect(validatePostDateEdit({ ...base, path: 'content/pages/a.md', nextContent: post('2026-13-01') })).toBeNull()
  })
  it('rejects an invalid date', () => {
    expect(validatePostDateEdit({ ...base, nextContent: post('2026-13-01') })).toContain('YYYY-MM-DD')
  })
  it('gates future dates on template version', () => {
    expect(validatePostDateEdit({ ...base, nextContent: post('2027-01-01') })).toContain('update the site template')
    expect(validatePostDateEdit({ ...base, templateVersion: '2026.09.17', nextContent: post('2027-01-01') })).toBeNull()
    expect(validatePostDateEdit({ ...base, templateVersion: null, nextContent: post('"2027-01-01"') })).toContain('update the site template')
  })
  it('keeps an unchanged future date editable', () => {
    expect(validatePostDateEdit({ ...base, prevContent: post('2027-01-01'), nextContent: post('2027-01-01') })).toBeNull()
  })
  it('allows past dates and missing dates', () => {
    expect(validatePostDateEdit({ ...base, nextContent: post('2026-01-01') })).toBeNull()
    expect(validatePostDateEdit({ ...base, nextContent: post() })).toBeNull()
  })
  it('lets an unchanged invalid legacy date through', () => {
    expect(validatePostDateEdit({ ...base, prevContent: post('"March 5, 2026"'), nextContent: post('"March 5, 2026"') })).toBeNull()
  })
  it('rejects a change to an invalid date', () => {
    expect(validatePostDateEdit({ ...base, prevContent: post('2026-01-01'), nextContent: post('"March 5, 2026"') })).toContain('YYYY-MM-DD')
  })
  it('keeps an unchanged quoted future date editable on an old template', () => {
    expect(validatePostDateEdit({ ...base, prevContent: post('"2027-01-01"'), nextContent: post('"2027-01-01"') })).toBeNull()
  })
})
