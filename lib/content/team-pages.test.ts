import { describe, expect, it } from 'vitest'
import type { SessionSchema } from '@/types/session-schema'
import {
  applyTeamGallery,
  applyTeamPagesToSitemap,
  bioMemberForPage,
  bioMarkdownFor,
  bioMembers,
  bioSourceFor,
  buildTeamGallerySection,
  isAboutPage,
  resolveAboutUrl,
  withTeamBioNav,
} from './team-pages'
import { pipelineTreatmentFor } from './directive-pipeline'
import { protectedTextsFor } from './qa/protected'
import { parseBlockAnnotations } from './block-annotation-validator'

type Member = NonNullable<SessionSchema['team']>[number]
const snap = (n: string) => ({ path: `snapshots/s/${n}.md`, capturedAt: 'x', words: 100, links: 0 })
const m = (over: Partial<Member>): Member => ({ name: 'X', title: '', certifications: [], bio: '', specializations: [], ...over })

const team: Member[] = [
  m({ name: 'Kim Siefkas', title: 'Accountant', siteOrder: 5, slug: 'kim-siefkas', photoUrl: 'p' }),
  m({
    name: 'Angela Parker',
    title: 'Partner',
    certifications: ['CPA', 'JD', 'Certified Public Accountant'],
    siteOrder: 0,
    slug: 'angela-parker',
    bioUrl: 'https://old.com/who-we-are/angela-parker',
    bioSnapshot: snap('a'),
  }),
  m({ name: 'Halle Brammer', title: 'Admin.', siteOrder: 7, slug: 'halle-brammer' }),
  m({
    name: 'Gone Person',
    slug: 'gone-person',
    teamDecision: 'remove',
    bioUrl: 'https://old.com/who-we-are/gone-person',
    bioSnapshot: snap('g'),
  }),
]
const schema: SessionSchema = { team }

describe('resolveAboutUrl', () => {
  it('prefers /about, then other top-level about addresses; ignores nested ones', () => {
    expect(resolveAboutUrl(['/services', '/who-we-are', '/about'])).toBe('/about')
    expect(resolveAboutUrl(['/who-we-are/', '/team'])).toBe('/who-we-are')
    expect(isAboutPage('/who-we-are/', ['/who-we-are/', '/team'])).toBe(true)
    expect(isAboutPage('/team', ['/who-we-are/', '/team'])).toBe(false)
    expect(resolveAboutUrl(['/about/our-team', '/services'])).toBeNull()
  })
})

describe('applyTeamPagesToSitemap', () => {
  const proposed: NonNullable<SessionSchema['proposed_sitemap']> = [
    { url: '/', title: 'Home', status: 'update' },
    { url: '/who-we-are', title: 'Who We Are', status: 'update' },
    { url: '/who-we-are/angela-parker', title: 'Angela Parker', status: 'update', parent: '/who-we-are' },
    { url: '/who-we-are/gone-person', title: 'Gone', status: 'update', parent: '/who-we-are' },
  ]

  it('adds a verbatim child page per active member with a bio, under the existing About page', () => {
    const out = applyTeamPagesToSitemap(schema, proposed)
    const kids = out.filter((p) => p.teamMember)
    expect(kids).toEqual([
      {
        url: '/who-we-are/angela-parker',
        title: 'Angela Parker',
        status: 'update',
        parent: '/who-we-are',
        mode: 'verbatim',
        teamMember: 'angela-parker',
      },
    ])
    // A removed member's old bio page is dropped; no duplicate for Angela.
    expect(out.map((p) => p.url)).toEqual(['/', '/who-we-are', '/who-we-are/angela-parker'])
  })

  it('creates /about when there is none and 301s the old bio address', () => {
    const out = applyTeamPagesToSitemap(schema, [
      { url: '/', title: 'Home', status: 'update' },
      { url: '/who-we-are/angela-parker', title: 'Angela', status: 'update' },
    ])
    expect(out.find((p) => p.url === '/about')).toMatchObject({ status: 'new', parent: '/' })
    expect(out.find((p) => p.teamMember)).toMatchObject({
      url: '/about/angela-parker',
      status: 'new',
      movedFrom: '/who-we-are/angela-parker',
    })
    expect(out.some((p) => p.url === '/who-we-are/angela-parker')).toBe(false)
  })

  it('is a full recompute: idempotent, and a member removed later loses their page', () => {
    const once = applyTeamPagesToSitemap(schema, proposed)
    expect(applyTeamPagesToSitemap(schema, once)).toEqual(once)
    const removed: SessionSchema = { team: team.map((t) => (t.name === 'Angela Parker' ? { ...t, teamDecision: 'remove' as const } : t)) }
    expect(applyTeamPagesToSitemap(removed, once).some((p) => p.teamMember)).toBe(false)
  })

  it('keeps the old bio page of an active member whose bio could not be captured', () => {
    const noSnap: SessionSchema = { team: team.map((t) => (t.name === 'Angela Parker' ? { ...t, bioSnapshot: undefined } : t)) }
    const out = applyTeamPagesToSitemap(noSnap, proposed)
    expect(out.some((p) => p.url === '/who-we-are/angela-parker' && !p.teamMember)).toBe(true)
  })

  it('leaves the sitemap alone when there is no team', () => {
    expect(applyTeamPagesToSitemap({}, proposed)).toEqual(proposed)
  })

  it('never takes over a page an operator directive drives', () => {
    const out = applyTeamPagesToSitemap(schema, [
      { url: '/about', title: 'About', status: 'update' },
      { url: '/who-we-are/angela-parker', title: 'A', status: 'update', directiveId: 'd1', mode: 'verbatim' },
    ])
    expect(out.find((p) => p.directiveId)).toBeDefined()
    expect(out.find((p) => p.teamMember)?.url).toBe('/about/angela-parker')
  })
})

describe('bio pages downstream', () => {
  it('maps a bio page URL to its member and makes the page verbatim from the snapshot', () => {
    expect(bioMemberForPage(schema, '/about/angela-parker')?.name).toBe('Angela Parker')
    expect(bioMemberForPage(schema, '/services/angela-parker')).toBeNull()
    expect(bioMemberForPage(schema, '/about/kim-siefkas')).toBeNull()
    expect(pipelineTreatmentFor(schema, '/about/angela-parker')).toEqual({
      generation_mode: 'verbatim',
      source_snapshot_path: 'snapshots/s/a.md',
      merge_source_urls: [],
    })
    expect(pipelineTreatmentFor(schema, '/about').generation_mode).toBe('generate')
  })
})

describe('buildTeamGallerySection', () => {
  const urls = ['/', '/about', '/about/angela-parker']

  it('lists every active member in old-site order, linking only those with a bio page', () => {
    const section = buildTeamGallerySection(schema, urls)!
    expect(section).toBe(
      [
        '<!-- block: team-grid | variant: gallery -->',
        '## Meet our team',
        '',
        '### Angela Parker, CPA, JD',
        'link: /about/angela-parker',
        'Partner',
        '',
        '### Kim Siefkas',
        'Accountant',
        '',
        '### Halle Brammer',
        'Admin',
      ].join('\n'),
    )
    const [ann] = parseBlockAnnotations(section)
    expect(ann).toMatchObject({ blockId: 'team-grid', variant: 'gallery' })
  })

  it('does not link a bio page the confirmed sitemap dropped', () => {
    expect(buildTeamGallerySection(schema, ['/', '/about'])).not.toContain('link:')
  })

  it('falls back to a plain linkless grid on templates before the gallery release', () => {
    const legacy = buildTeamGallerySection(schema, urls, '2026.09.17')!
    expect(legacy.startsWith('<!-- block: team-grid -->')).toBe(true)
    expect(legacy).not.toContain('link:')
    expect(buildTeamGallerySection(schema, urls, '2026.09.18')).toContain('variant: gallery')
    expect(buildTeamGallerySection(schema, urls, null)).not.toContain('link:')
    expect(buildTeamGallerySection(schema, urls, undefined)).toContain('variant: gallery')
  })

  it('shows one card per person when the roster stores name variants', () => {
    const dupes: SessionSchema = {
      team: [m({ name: 'Stephen P. Pryor, CPA', title: 'Owner', addedByOperator: true }), m({ name: 'Stephen Pryor', photoUrl: 'p', siteOrder: 0 }), m({ name: 'Nancy Pryor', siteOrder: 1 })],
    }
    const section = buildTeamGallerySection(dupes, urls)!
    expect(section.match(/^### /gm)).toHaveLength(2)
    expect(section).toContain('### Stephen Pryor')
  })

  it('merges credentials from the name and certifications without repeating them', () => {
    const s2 = buildTeamGallerySection({ team: [m({ name: 'Ann Lee, CPA', certifications: ['CPA', 'CFP'] }), m({ name: 'Bo Chen' })] }, urls)!
    expect(s2).toContain('### Ann Lee, CPA, CFP\n')
  })

  it('after a capture, shows only people on the team page plus hand-added ones', () => {
    const mixed: SessionSchema = {
      team: [
        m({ name: 'On Page', siteOrder: 0 }),
        m({ name: 'Former Person', title: 'Tax Accountant (former)' }),
        m({ name: 'Hand Added', addedByOperator: true }),
      ],
    }
    const section = buildTeamGallerySection(mixed, urls)!
    expect(section).toContain('### On Page')
    expect(section).toContain('### Hand Added')
    expect(section).not.toContain('Former Person')
    // No capture yet: everyone active.
    expect(buildTeamGallerySection({ team: [m({ name: 'A' }), m({ name: 'B' })] }, urls)).toContain('### B')
  })

  it('returns null for a one-person team', () => {
    expect(buildTeamGallerySection({ team: [team[0]] }, urls)).toBeNull()
  })
})

describe('applyTeamGallery', () => {
  const gallery = '<!-- block: team-grid | variant: gallery -->\n## Meet our team\n\n### A\n\n### B'
  const intro = '<!-- block: content-prose -->\n## Our story\n\nText.\n\n'
  const writerTeam = '<!-- block: team-grid | variant: 3-col -->\n## Team\n\n### A\nBio.\n\n'
  const cta = '<!-- block: cta-banner -->\n## Talk to us\n\nCall.'

  it("replaces the writer's team sections with one gallery", () => {
    const out = applyTeamGallery(intro + writerTeam + writerTeam + cta, gallery)
    expect(out).toBe(`${intro}${gallery}\n\n${cta}`)
  })

  it('inserts before a closing CTA, else appends', () => {
    expect(applyTeamGallery(intro + cta, gallery)).toBe(`${intro}${gallery}\n\n${cta}`)
    expect(applyTeamGallery(intro.trimEnd(), gallery)).toBe(`${intro}${gallery}`)
  })
})

describe('withTeamBioNav', () => {
  const bios = [{ url: '/about/angela-parker', label: 'Angela Parker' }]

  it('flags bio pages already in the nav as side-nav only', () => {
    const nav = withTeamBioNav(
      { primary: [{ label: 'About', url: '/about', children: [{ label: 'Angela Parker', url: '/about/angela-parker' }] }] },
      bios,
    )
    expect(nav.primary[0].children).toEqual([{ label: 'Angela Parker', url: '/about/angela-parker', sideNavOnly: true }])
  })

  it('adds missing bio pages under About (a curated nav never lists them)', () => {
    const nav = withTeamBioNav({ primary: [{ label: 'Services', url: '/services' }, { label: 'About', url: '/about' }] }, bios)
    expect(nav.primary[1].children).toEqual([{ label: 'Angela Parker', url: '/about/angela-parker', sideNavOnly: true }])
  })
})

describe('withTeamBioNav nesting', () => {
  it('finds About under another top-level item', () => {
    const nav = withTeamBioNav(
      { primary: [{ label: 'Firm', url: '/firm-info', children: [{ label: 'About', url: '/about' }] }] },
      [{ url: '/about/ann', label: 'Ann' }],
    )
    expect(nav.primary[0].children?.[0].children).toEqual([{ label: 'Ann', url: '/about/ann', sideNavOnly: true }])
  })
})

describe('QA protection', () => {
  it('protects the gallery section from QA patches', () => {
    const body = '<!-- block: content-prose -->\n## Story\n\nText.\n\n<!-- block: team-grid | variant: gallery -->\n## Meet our team\n\n### A\nPartner\n\n### B\nAdmin'
    const texts = protectedTextsFor(body, false, [])
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('### A')
  })
})

describe('bio text without a captured page', () => {
  const rep = m({ name: 'Rep Locked', slug: 'rep-locked', bio: 'Exact words the rep kept.', bioVerbatim: true, bioSnapshot: snap('r'), siteOrder: 0 })
  const roster = m({ name: 'Roster Bio', slug: 'roster-bio', bio: 'Bio typed into the MBP.', siteOrder: 1 })
  const captured = m({ name: 'Captured', slug: 'captured', bio: 'AI text', bioSnapshot: snap('c'), siteOrder: 2 })
  const none = m({ name: 'No Bio', slug: 'no-bio', siteOrder: 3 })
  const s2: SessionSchema = { team: [rep, roster, captured, none] }

  it('orders the source: rep-locked > captured > roster > none', () => {
    expect([rep, roster, captured, none].map(bioSourceFor)).toEqual(['operator', 'roster', 'snapshot', null])
    expect(bioMarkdownFor(rep)).toBe('Exact words the rep kept.')
    expect(bioMarkdownFor(captured)).toBeNull()
  })

  it('gives every member with bio text a page and a linked card', () => {
    expect(bioMembers(s2).map((x) => x.name)).toEqual(['Rep Locked', 'Roster Bio', 'Captured'])
    const section = buildTeamGallerySection(s2, ['/about', '/about/rep-locked', '/about/roster-bio', '/about/captured'])!
    expect(section).toContain('link: /about/roster-bio')
    expect(section).toContain('link: /about/rep-locked')
    expect(section).not.toContain('link: /about/no-bio')
  })

  it('makes a roster-bio page verbatim with no snapshot path', () => {
    expect(pipelineTreatmentFor(s2, '/about/roster-bio')).toEqual({ generation_mode: 'verbatim', source_snapshot_path: null, merge_source_urls: [] })
    expect(pipelineTreatmentFor(s2, '/about/rep-locked').source_snapshot_path).toBeNull()
    expect(pipelineTreatmentFor(s2, '/about/captured').source_snapshot_path).toBe('snapshots/s/c.md')
  })

  it('keeps a rep-locked member in the gallery after a capture even if not on the team page', () => {
    const s3: SessionSchema = { team: [m({ name: 'On Page', siteOrder: 0 }), m({ name: 'Kept By Rep', bio: 'x', bioVerbatim: true })] }
    expect(buildTeamGallerySection(s3, ['/about'])).toContain('### Kept By Rep')
  })
})
