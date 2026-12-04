import { describe, expect, it } from 'vitest'
import { assignTeamSlugs, mergeDirectoryIntoTeam, type CapturedCard, type TeamMember } from './merge'
import { rankListingCandidates } from './capture'

const snap = (n: number) => ({ path: `snapshots/s/${n}.md`, capturedAt: 'x', words: 100, links: 0 })
const card = (over: Partial<CapturedCard>): CapturedCard => ({
  name: 'X',
  title: '',
  credentials: [],
  photoUrl: null,
  bioUrl: null,
  inlineBio: null,
  order: 0,
  snapshot: null,
  ...over,
})
const member = (over: Partial<TeamMember>): TeamMember => ({
  name: 'X',
  title: '',
  certifications: [],
  bio: '',
  specializations: [],
  ...over,
})

describe('mergeDirectoryIntoTeam', () => {
  it('appends new people and refreshes old-site facts without touching operator data', () => {
    const team = [
      member({ name: 'Angela Parker, CPA', title: 'Managing Partner', bio: 'AI bio', teamDecision: 'remove', certifications: ['CPA'] }),
    ]
    const { team: next, added } = mergeDirectoryIntoTeam(team, [
      card({ name: 'Angela Parker', title: 'Partner', credentials: ['CPA', 'JD'], photoUrl: 'p1', bioUrl: 'b1', snapshot: snap(1), order: 0 }),
      card({ name: 'Halle Brammer', title: 'Admin', order: 1 }),
    ])
    expect(added).toBe(1)
    expect(next[0]).toMatchObject({
      name: 'Angela Parker, CPA',
      title: 'Managing Partner',
      bio: 'AI bio',
      teamDecision: 'remove',
      certifications: ['CPA'],
      photoUrl: 'p1',
      bioUrl: 'b1',
      bioSnapshot: snap(1),
      siteOrder: 0,
    })
    expect(next[1]).toMatchObject({ name: 'Halle Brammer', title: 'Admin', bio: '', siteOrder: 1, slug: 'halle-brammer' })
    expect(next[1].photoUrl).toBeUndefined()
  })

  it('clears the page position of people no longer on the team page', () => {
    const { team: next } = mergeDirectoryIntoTeam(
      [member({ name: 'Left Firm', siteOrder: 3 }), member({ name: 'Ann Lee', siteOrder: 0 })],
      [card({ name: 'Ann Lee', order: 0 })],
    )
    expect(next[0].siteOrder).toBeUndefined()
    expect(next[1].siteOrder).toBe(0)
  })

  it('keeps an earlier bio snapshot when a re-capture of the same bio page fails', () => {
    const team = [member({ name: 'Ann Lee', bioUrl: 'b', bioSnapshot: snap(1) })]
    const { team: next } = mergeDirectoryIntoTeam(team, [card({ name: 'Ann Lee', bioUrl: 'b', snapshot: null })])
    expect(next[0].bioSnapshot).toEqual(snap(1))
  })

  it('drops the snapshot when the person no longer has any bio on the old site', () => {
    const team = [member({ name: 'Ann Lee', bioUrl: 'b', bioSnapshot: snap(1) })]
    const { team: next } = mergeDirectoryIntoTeam(team, [card({ name: 'Ann Lee' })])
    expect(next[0].bioSnapshot).toBeUndefined()
    expect(next[0].bioUrl).toBeUndefined()
  })

  it('skips null holes in the stored array', () => {
    const { team: next } = mergeDirectoryIntoTeam([null, member({ name: 'Ann Lee' })], [])
    expect(next.map((m) => m.name)).toEqual(['Ann Lee'])
  })
})

describe('assignTeamSlugs', () => {
  it('keeps existing slugs and de-duplicates new ones', () => {
    const out = assignTeamSlugs([
      member({ name: 'John Smith', slug: 'john-smith' }),
      member({ name: 'John Smith, CPA' }),
      member({ name: 'Mary Jones' }),
      member({ name: 'Old Dup', slug: 'john-smith' }),
    ])
    expect(out.map((m) => m.slug)).toEqual(['john-smith', 'john-smith-2', 'mary-jones', 'old-dup'])
  })
})

describe('bio page slugs', () => {
  it("uses the old bio page's address as the slug", () => {
    const out = assignTeamSlugs([member({ name: 'Stephen P. Pryor, CPA', bioUrl: 'https://pryorcpa.com/who-we-are/stephen-pryor' })])
    expect(out[0].slug).toBe('stephen-pryor')
  })
})

describe('rankListingCandidates', () => {
  it('ranks people pages first, keeps nested listings, drops articles, service pages and the homepage', () => {
    expect(
      rankListingCandidates([
        'https://f.com/about/',
        'https://f.com/',
        'https://f.com/the-summer-staffing-playbook-mastering-summer-workforce-planning',
        'https://f.com/service/medical-professionals/',
        'https://f.com/who-we-are/our-team/',
        'https://f.com/who-we-are',
        'https://f.com/about',
        'https://f.com/meet-the-team/your-team/',
      ]),
    ).toEqual([
      'https://f.com/who-we-are/our-team/',
      'https://f.com/meet-the-team/your-team/',
      'https://f.com/about/',
      'https://f.com/who-we-are',
    ])
  })
})

describe('person matching', () => {
  it('matches name variants with middle initials, credentials and suffixes', () => {
    const team = [member({ name: 'Stephen P. Pryor, CPA' }), member({ name: 'Francis A. Moran Jr.' })]
    const { team: next, added } = mergeDirectoryIntoTeam(team, [
      card({ name: 'Stephen Pryor', bioUrl: 'b', snapshot: snap(1) }),
      card({ name: 'Francis Moran Jr' }),
    ])
    expect(added).toBe(0)
    expect(next[0]).toMatchObject({ name: 'Stephen P. Pryor, CPA', bioUrl: 'b' })
  })

  it('never merges two different people', () => {
    const { added } = mergeDirectoryIntoTeam(
      [member({ name: 'John Smith Sr.' }), member({ name: 'Mary Smith' })],
      [card({ name: 'John Smith Jr.' }), card({ name: 'Mary Ann Smith' })],
    )
    expect(added).toBe(2)
  })
})
