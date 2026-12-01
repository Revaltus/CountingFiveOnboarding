import { describe, expect, it } from 'vitest'
import type { SessionSchema } from '@/types/session-schema'
import { reconcileSitemapWithReviews } from './sitemap-reconcile'

type Page = NonNullable<SessionSchema['proposed_sitemap']>[number]

const niche = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, description: '', icp: '', painPoints: '', valueProp: '', ...extra }) as NonNullable<SessionSchema['niches']>[number]
const service = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, description: '', offerings: [], ...extra }) as NonNullable<SessionSchema['services']>[number]

const PAGES: Page[] = [
  { url: '/', title: 'Home', status: 'update' },
  { url: '/services', title: 'Services', status: 'new', parent: '/' },
  { url: '/services/tax-planning', title: 'Tax planning', status: 'new', parent: '/services' },
  { url: '/services/payroll', title: 'Payroll', status: 'new', parent: '/services' },
  { url: '/what-we-do/bookkeeping', title: 'Bookkeeping', status: 'update', parent: '/services' },
  { url: '/industries', title: 'Industries we serve', status: 'new', parent: '/' },
  { url: '/industries/dental', title: 'Dental', status: 'new', parent: '/industries' },
  { url: '/industries/dental/payroll', title: 'Payroll for dentists', status: 'new', parent: '/industries/dental' },
  { url: '/industries/construction', title: 'Construction', status: 'new', parent: '/industries' },
  { url: '/industries/construction/job-costing', title: 'Job costing', status: 'new', parent: '/industries/construction' },
]

describe('reconcileSitemapWithReviews', () => {
  it('drops pages for dropped industries/services and their children, and nests survivors', () => {
    const schema: SessionSchema = {
      services: [service('Tax Planning'), service('Payroll', { status: 'dropped' }), service('Bookkeeping')],
      niches: [niche('Dental'), niche('Construction', { status: 'dropped' })],
    }
    const out = reconcileSitemapWithReviews(schema, PAGES)
    const urls = out.map((p) => p.url)
    expect(urls).not.toContain('/services/payroll')
    expect(urls).not.toContain('/industries/construction')
    expect(urls).not.toContain('/industries/construction/job-costing')
    // Dental's own payroll page isn't the top-level Payroll service.
    expect(urls).toContain('/industries/dental/payroll')
    expect(urls).toContain('/services/bookkeeping')
    expect(out.find((p) => p.url === '/services/bookkeeping')?.movedFrom).toBe('/what-we-do/bookkeeping')
  })

  it('drops pages for block items but keeps the hub they render on', () => {
    const schema: SessionSchema = {
      services: [service('Tax Planning', { pageTreatment: 'block' }), service('Payroll', { pageTreatment: 'block' }), service('Bookkeeping', { pageTreatment: 'block' })],
      niches: [niche('Dental'), niche('Construction')],
    }
    const urls = reconcileSitemapWithReviews(schema, PAGES).map((p) => p.url)
    expect(urls).toContain('/services')
    expect(urls).not.toContain('/services/tax-planning')
    expect(urls).not.toContain('/services/payroll')
  })

  it('drops sub-service pages that are no longer promoted to their own page', () => {
    const schema: SessionSchema = {
      niches: [niche('Dental', { subCategories: [{ name: 'Payroll', pageTreatment: 'block' }] })],
    }
    const urls = reconcileSitemapWithReviews(schema, PAGES).map((p) => p.url)
    expect(urls).not.toContain('/industries/dental/payroll')
    expect(urls).toContain('/industries/dental')
  })

  it('drops removed and chat-skipped pages but keeps directive-driven ones', () => {
    const schema: SessionSchema = {
      _meta: {
        phase3_completed_chunks: [], phase4_resolved_tiers: { tier1_done: false, tier2_done: false },
        phase4_flagged_for_followup: [], admin_overrides: {},
        removed_pages: ['/industries/dental/'],
        sitemap_decisions: { skip_new_pages: ['/services/tax-planning'] },
      },
    }
    const pages: Page[] = [...PAGES, { url: '/our-story', title: 'Our story', status: 'update', directiveId: 'd1' }]
    const urls = reconcileSitemapWithReviews(schema, pages).map((p) => p.url)
    expect(urls).not.toContain('/industries/dental')
    expect(urls).not.toContain('/industries/dental/payroll')
    expect(urls).not.toContain('/services/tax-planning')
    expect(urls).toContain('/our-story')
  })

  it('is idempotent', () => {
    const schema: SessionSchema = { services: [service('Payroll', { status: 'dropped' })] }
    const once = reconcileSitemapWithReviews(schema, PAGES)
    expect(reconcileSitemapWithReviews(schema, once)).toEqual(once)
  })
})

describe('nextRemovedPages', () => {
  it('adds removed pages, ignores renames, releases re-added pages', async () => {
    const { nextRemovedPages } = await import('./sitemap-reconcile')
    const base: Page[] = [
      { url: '/a', title: 'A', status: 'new' },
      { url: '/b', title: 'B', status: 'new' },
      { url: '/c', title: 'C', status: 'new' },
    ]
    const next: Page[] = [
      { url: '/a', title: 'A', status: 'new' },
      { url: '/b-renamed', title: 'B', status: 'new' },
      { url: '/old', title: 'Old', status: 'new' },
    ]
    expect(nextRemovedPages(['/old/', '/z'], base, next).sort()).toEqual(['/c', '/z'])
  })
})

describe('reconcileSitemapWithReviews — operator-added pages', () => {
  it('keeps a hand-added page even when its slug matches a block item', () => {
    const schema: SessionSchema = { services: [service('Payroll', { pageTreatment: 'block' })] }
    const urls = reconcileSitemapWithReviews(schema, PAGES, new Set(['/services/payroll'])).map((p) => p.url)
    expect(urls).toContain('/services/payroll')
  })

  it('records a removal even when another page shares its title', async () => {
    const { nextRemovedPages } = await import('./sitemap-reconcile')
    const base: Page[] = [{ url: '/a/faq', title: 'FAQ', status: 'new' }, { url: '/b/faq', title: 'FAQ', status: 'new' }]
    expect(nextRemovedPages([], base, [base[0]])).toEqual(['/b/faq'])
  })
})

describe('reconcileSitemapWithReviews — content exclusions from the chat', () => {
  it('drops a kept industry page the operator excluded ("Estates and Trusts" vs "Estates & Trusts")', () => {
    const schema: SessionSchema = {
      niches: [niche('Estates & Trusts'), niche('Dental')],
      business: { contentExclusions: ['Estates and Trusts', 'Realtors as a target audience'] } as SessionSchema['business'],
    }
    const pages: Page[] = [
      { url: '/industries', title: 'Industries we serve', status: 'new', parent: '/' },
      { url: '/industries/estates-and-trusts', title: 'Estates & Trusts', status: 'new', parent: '/industries' },
      { url: '/industries/dental', title: 'Dental | Acme CPAs', status: 'update', parent: '/industries' },
    ]
    const urls = reconcileSitemapWithReviews(schema, pages).map((p) => p.url)
    expect(urls).not.toContain('/industries/estates-and-trusts')
    expect(urls).toContain('/industries/dental')
  })

  it('lets an operator re-add a page the chat skipped', () => {
    const schema: SessionSchema = {
      _meta: {
        phase3_completed_chunks: [], phase4_resolved_tiers: { tier1_done: false, tier2_done: false },
        phase4_flagged_for_followup: [], admin_overrides: {},
        sitemap_decisions: { skip_new_pages: ['/services/payroll'] },
      },
    }
    const urls = reconcileSitemapWithReviews(schema, PAGES, new Set(['/services/payroll'])).map((p) => p.url)
    expect(urls).toContain('/services/payroll')
  })
})
