import { describe, it, expect } from 'vitest'
import { extractPublishedDate, resolveImportDate, resolveRedraftDate } from './published-date'
import { splitFile } from '@/lib/editor/frontmatter'
import { todayInSiteTz } from './post-dates'

describe('extractPublishedDate', () => {
  it('reads article:published_time', () => {
    const html = '<head><meta property="article:published_time" content="2023-04-05T10:00:00-05:00"></head>'
    expect(extractPublishedDate(html)).toBe('2023-04-05')
  })
  it('reads JSON-LD datePublished inside @graph', () => {
    const ld = JSON.stringify({ '@graph': [{ '@type': 'WebSite' }, { '@type': 'Article', datePublished: '2021-11-30T08:00:00Z' }] })
    expect(extractPublishedDate(`<script type="application/ld+json">${ld}</script>`)).toBe('2021-11-30')
  })
  it('reads the first <time datetime>', () => {
    expect(extractPublishedDate('<p><time datetime="2022-01-09">Jan 9</time></p>')).toBe('2022-01-09')
  })
  it('returns null with no date or a garbage date', () => {
    expect(extractPublishedDate('<p>Hi</p>')).toBeNull()
    expect(extractPublishedDate('<meta property="article:published_time" content="yesterday">')).toBeNull()
    expect(extractPublishedDate('<time datetime="2022-13-45">x</time>')).toBeNull()
  })
})

describe('resolveRedraftDate', () => {
  const fm = (d: string) => splitFile(`---\ntitle: "T"\n${d}\n---\nBody\n`).frontmatter
  it('keeps the existing date, quoted or not', () => {
    expect(resolveRedraftDate(fm('date: 2025-01-15'))).toBe('2025-01-15')
    expect(resolveRedraftDate(fm('date: "2025-01-15"'))).toBe('2025-01-15')
    expect(resolveRedraftDate(fm("date: '2025-01-15'"))).toBe('2025-01-15')
  })
  it('falls back to today for a missing or invalid date or no post', () => {
    expect(resolveRedraftDate(fm('date: soon'))).toBe(todayInSiteTz())
    expect(resolveRedraftDate(fm('x: 1'))).toBe(todayInSiteTz())
    expect(resolveRedraftDate(null)).toBe(todayInSiteTz())
  })
})

describe('resolveImportDate', () => {
  const today = '2026-12-02'
  it('clamps a future date to today', () => {
    expect(resolveImportDate('<time datetime="2027-01-09">x</time>', today)).toBe(today)
  })
  it('keeps a past meta date', () => {
    expect(resolveImportDate('<meta property="article:published_time" content="2023-04-05T10:00:00-05:00">', today)).toBe('2023-04-05')
  })
  it('uses today when there is no date', () => {
    expect(resolveImportDate('<p>Hi</p>', today)).toBe(today)
  })
})
