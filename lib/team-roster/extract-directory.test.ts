import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fallbackCards, pageTokens, stripSiteChrome, validateCards } from './extract-directory'

const URL = 'https://www.parkerswearngin.com/who-we-are'
const html = readFileSync(join(__dirname, '__fixtures__/parkerswearngin-who-we-are.html'), 'utf8')
const NAMES = [
  'Angela Parker',
  'Jennifer Swearngin',
  'Kathy Lange',
  'Janet Williams',
  'Jenny Popp',
  'Kim Siefkas',
  'Halle Brammer',
  'Scott Fullerton',
]
const BIO = (slug: string) => `https://www.parkerswearngin.com/who-we-are/${slug}`

describe('pageTokens', () => {
  const t = pageTokens(html, URL)

  it('keeps every person on the page, including those with no photo or bio link', () => {
    for (const n of NAMES) expect(t.stream).toContain(n)
  })

  it('records the 6 headshots and the 4 bio links as known URLs', () => {
    const headshots = [...t.imageUrls].filter((u) => u.includes('firm-78914958/'))
    expect(headshots).toHaveLength(6)
    for (const s of ['angela-parker', 'jennifer-swearngin', 'kathy-lange', 'janet-williams']) {
      expect(t.linkUrls.has(BIO(s))).toBe(true)
    }
    expect(t.linkUrls.has(BIO('jenny-popp'))).toBe(false)
  })

  it('drops site chrome and resolves lazy images and background images', () => {
    const page = pageTokens(
      `<body><header><a href="/about">About</a></header><main>
        <div class="card"><header><h3>Ann Lee</h3></header><img data-src="/img/ann.jpg" src="data:image/gif;base64,x"></div>
        <div style="background-image: url('/img/bo.jpg')"><h3>Bo Chen</h3></div>
      </main><footer>Footer text</footer></body>`,
      'https://firm.com/team',
    )
    expect(page.stream).toContain('[IMG https://firm.com/img/ann.jpg]')
    expect(page.stream).toContain('[IMG https://firm.com/img/bo.jpg]')
    expect(page.stream).toContain('Ann Lee')
    expect(page.stream).not.toContain('Footer text')
  })
})

describe('validateCards', () => {
  const t = pageTokens(html, URL)
  const photo = [...t.imageUrls].find((u) => u.includes('Angela-Parker'))!

  it('keeps people with no photo or bio and checks every URL against the page', () => {
    const cards = validateCards(
      {
        people: [
          { name: 'Angela Parker', title: 'Partner', credentials: ['CPA', 'JD'], photo, bio_link: BIO('angela-parker'), inline_bio: '' },
          { name: 'Halle Brammer', title: 'Admin', credentials: [], photo: '', bio_link: '', inline_bio: '' },
          { name: 'Kim Siefkas', title: 'Accountant', photo: 'https://evil.example/x.jpg', bio_link: 'https://evil.example/kim' },
        ],
      },
      t,
      URL,
    )!
    expect(cards.map((c) => c.name)).toEqual(['Angela Parker', 'Halle Brammer', 'Kim Siefkas'])
    expect(cards[0]).toMatchObject({ photoUrl: photo, bioUrl: BIO('angela-parker'), credentials: ['CPA', 'JD'], order: 0 })
    expect(cards[1]).toMatchObject({ photoUrl: null, bioUrl: null })
    expect(cards[2]).toMatchObject({ photoUrl: null, bioUrl: null })
  })

  it('drops invented people, duplicates, and a bio link back to the listing itself', () => {
    const cards = validateCards(
      {
        people: [
          { name: 'Made Up Person', title: 'Partner' },
          { name: 'Jenny Popp', bio_link: URL },
          { name: 'Jenny Popp, CPA' },
        ],
      },
      t,
      URL,
    )!
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ name: 'Jenny Popp', bioUrl: null })
  })

  it('accepts an inline bio only when it is the page text word for word', () => {
    const bio = 'Ann has advised family-owned manufacturers for twenty years on tax planning, succession, and cost accounting across three states and two acquisitions.'
    const page = pageTokens(`<main><h3>Ann Lee</h3><p>Partner</p><p>${bio}</p><h3>Bo Chen</h3></main>`, 'https://firm.com/team')
    const exact = validateCards({ people: [{ name: 'Ann Lee', inline_bio: bio }] }, page, 'https://firm.com/team')!
    expect(exact[0].inlineBio).toBe(bio)
    const paraphrase = validateCards(
      { people: [{ name: 'Ann Lee', inline_bio: bio.replace('twenty', '20') }] },
      page,
      'https://firm.com/team',
    )!
    expect(paraphrase[0].inlineBio).toBeNull()
  })

  it('drops a bio link that several cards share', () => {
    const shared = BIO('angela-parker')
    const cards = validateCards(
      { people: [{ name: 'Jenny Popp', bio_link: shared }, { name: 'Kim Siefkas', bio_link: shared }, { name: 'Kathy Lange', bio_link: BIO('kathy-lange') }] },
      t,
      URL,
    )!
    expect(cards.map((c) => c.bioUrl)).toEqual([null, null, BIO('kathy-lange')])
  })

  it('returns null for an unusable response', () => {
    expect(validateCards({ nope: true }, t, URL)).toBeNull()
  })
})

describe('fallbackCards', () => {
  it('builds one card per bio link with its name, title, credentials and photo', () => {
    const cards = fallbackCards(html, URL)
    expect(cards.map((c) => [c.name, c.title, c.credentials.join('/'), !!c.photoUrl])).toEqual([
      ['Angela Parker', 'Partner', 'CPA/JD/LL.M', true],
      ['Jennifer Swearngin', 'Partner', 'CPA', true],
      ['Kathy Lange', 'Accountant', 'CPA', true],
      ['Janet Williams', 'Accountant', '', true],
    ])
  })
})

describe('stripSiteChrome', () => {
  it('drops a site-wide banner that is also on the homepage and keeps the bio', () => {
    const banner = "Believe it or not...it's TAX TIME!! We have a new, safe, method for sending your returns!"
    const bio = 'Angela attended William Jewell where she received her Bachelor of Science in Accounting.'
    const md = `${banner}\n\n![](https://x/a.jpg)\n\n#### Angela Parker, CPA - Partner\n\n${bio}`
    const out = stripSiteChrome(md, `Home ${banner} Welcome to the firm`)
    expect(out).not.toContain('TAX TIME')
    expect(out).toContain(bio)
    expect(out).toContain('#### Angela Parker, CPA - Partner')
    expect(stripSiteChrome(md, '')).toBe(md)
  })
})
