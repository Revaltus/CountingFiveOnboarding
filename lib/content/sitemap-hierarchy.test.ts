import { describe, expect, it } from 'vitest'
import { normalizeSitemapHierarchy, renameSitemapPage, subtreeKeys } from './sitemap-hierarchy'

describe('normalizeSitemapHierarchy', () => {
  it('nests an existing page under its parent and records where it moved from', () => {
    const out = normalizeSitemapHierarchy([
      { url: '/services', title: 'Services', status: 'new', parent: '/' },
      { url: 'https://acme.example/what-we-do/tax-planning/', title: 'Tax planning', status: 'update', parent: '/services' },
    ])
    expect(out[1]).toMatchObject({ url: '/services/tax-planning', parent: '/services', movedFrom: '/what-we-do/tax-planning' })
  })

  it('does not set movedFrom on new pages and leaves top-level and orphan pages alone', () => {
    const out = normalizeSitemapHierarchy([
      { url: '/about-us/team', title: 'Team', status: 'update', parent: '/' },
      { url: '/what-we-do/audit', title: 'Audit', status: 'new', parent: '/missing-hub' },
      { url: '/industries', title: 'Industries', status: 'new', parent: '/' },
      { url: '/sectors/dental', title: 'Dental', status: 'new', parent: '/industries' },
    ])
    expect(out.map((p) => p.url)).toEqual(['/about-us/team', '/what-we-do/audit', '/industries', '/industries/dental'])
    expect(out.every((p) => !('movedFrom' in p))).toBe(true)
  })

  it('follows a re-parented hub down to grandchildren', () => {
    const out = normalizeSitemapHierarchy([
      { url: '/industries/construction/job-costing', title: 'Job costing', status: 'new', parent: '/industries/construction' },
      { url: '/industries/construction', title: 'Construction', status: 'new', parent: '/who-we-serve' },
      { url: '/who-we-serve', title: 'Who we serve', status: 'update', parent: '/' },
    ])
    expect(out[0].url).toBe('/who-we-serve/construction/job-costing')
    expect(out[0].parent).toBe('/who-we-serve/construction')
  })

  it('suffixes a collision instead of producing duplicate URLs', () => {
    const out = normalizeSitemapHierarchy([
      { url: '/services', title: 'Services', status: 'new', parent: '/' },
      { url: '/services/tax', title: 'Tax', status: 'new', parent: '/services' },
      { url: '/what-we-do/tax', title: 'Tax (old)', status: 'update', parent: '/services' },
    ])
    expect(out.map((p) => p.url)).toEqual(['/services', '/services/tax', '/services/tax-2'])
  })

  it('survives a parent cycle', () => {
    const out = normalizeSitemapHierarchy([
      { url: '/a', title: 'A', parent: '/b' },
      { url: '/b', title: 'B', parent: '/a' },
    ])
    expect(out).toHaveLength(2)
  })

  it('clears movedFrom when a page returns to its original address', () => {
    const out = normalizeSitemapHierarchy([
      { url: '/what-we-do/tax', title: 'Tax', status: 'update', parent: '/', movedFrom: '/what-we-do/tax' },
    ])
    expect(out[0].movedFrom).toBeUndefined()
  })
})

describe('renameSitemapPage', () => {
  it('renaming a hub moves its children with it', () => {
    const out = renameSitemapPage(
      [
        { url: '/what-we-do', title: 'Services', status: 'update', parent: '/' },
        { url: '/what-we-do/tax', title: 'Tax', status: 'update', parent: '/what-we-do' },
      ],
      '/what-we-do',
      '/services',
    )
    expect(out).toEqual([
      { url: '/services', title: 'Services', status: 'update', parent: '/', movedFrom: '/what-we-do' },
      { url: '/services/tax', title: 'Tax', status: 'update', parent: '/services', movedFrom: '/what-we-do/tax' },
    ])
  })
})

describe('subtreeKeys', () => {
  it('collects a page and all of its descendants', () => {
    const keys = subtreeKeys(
      [
        { url: '/industries/dental', title: 'Dental', parent: '/industries' },
        { url: '/industries/dental/payroll', title: 'Payroll', parent: '/industries/dental' },
        { url: '/industries/legal', title: 'Legal', parent: '/industries' },
      ],
      '/industries/dental',
    )
    expect([...keys].sort()).toEqual(['/industries/dental', '/industries/dental/payroll'])
  })
})

describe('normalizeSitemapHierarchy — directive pages', () => {
  it('never moves a page an operator directive drives', () => {
    const out = normalizeSitemapHierarchy([
      { url: '/services', title: 'Services', status: 'new', parent: '/' },
      { url: '/old/tax', title: 'Tax', status: 'update', parent: '/services', directiveId: 'd1' },
    ])
    expect(out[1].url).toBe('/old/tax')
    expect('movedFrom' in out[1]).toBe(false)
  })
})
