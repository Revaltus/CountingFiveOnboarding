import { describe, expect, it } from 'vitest'
import {
  COPY_RUN_WORDS,
  SourceArticleError,
  copiedPassages,
  headingsOf,
  normalizeSourceUrl,
  parseSourceArticle,
  sourceModeFor,
} from './source-article'

const para = (n: number, word = 'deduction') =>
  Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ')

const articleHtml = (body: string, extraHead = '') => `<!doctype html><html><head>
<title>Year-End Tax Moves | Example CPA</title>
<meta name="description" content="Five moves to make before December 31.">
${extraHead}
</head><body><nav>Home About</nav><article>
<h1>Year-End Tax Moves</h1>
<h2>Harvest losses</h2>
<p>${body}</p>
<img src="/img/chart.png" alt="chart">
<h2>Max out retirement</h2>
<p>${body}</p>
</article><footer>© Example</footer></body></html>`

describe('normalizeSourceUrl', () => {
  it('accepts http(s) and bare hosts, drops the fragment', () => {
    expect(normalizeSourceUrl('https://example.com/blog/post#top')).toBe('https://example.com/blog/post')
    expect(normalizeSourceUrl('  example.com/blog/post ')).toBe('https://example.com/blog/post')
  })
  it('rejects non-web schemes, credentials, bare words and non-strings', () => {
    expect(normalizeSourceUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeSourceUrl('ftp://example.com/x')).toBeNull()
    expect(normalizeSourceUrl('https://user:pw@example.com/x')).toBeNull()
    expect(normalizeSourceUrl('localhost')).toBeNull()
    expect(normalizeSourceUrl('')).toBeNull()
    expect(normalizeSourceUrl(42)).toBeNull()
  })
})

describe('sourceModeFor', () => {
  it('is own_site for the client domain with or without www', () => {
    expect(sourceModeFor('https://www.firm.com/blog/a', 'https://firm.com')).toBe('own_site')
    expect(sourceModeFor('https://firm.com/blog/a', 'www.firm.com')).toBe('own_site')
  })
  it('is third_party for any other host or a missing website_url', () => {
    expect(sourceModeFor('https://journalofaccountancy.com/a', 'https://firm.com')).toBe('third_party')
    expect(sourceModeFor('https://firm.com.evil.io/a', 'https://firm.com')).toBe('third_party')
    expect(sourceModeFor('https://firm.com/a', null)).toBe('third_party')
  })
})

describe('parseSourceArticle', () => {
  it('extracts title, excerpt, headings and drops images', () => {
    const a = parseSourceArticle(articleHtml(para(100)), 'https://example.com/blog/year-end', '2026-12-14')
    expect(a.title).toContain('Year-End Tax Moves')
    expect(a.excerpt).toBe('Five moves to make before December 31.')
    expect(a.headings).toEqual(expect.arrayContaining(['Harvest losses', 'Max out retirement']))
    expect(a.markdown).not.toContain('![')
    expect(a.publishedDate).toBe('2026-12-14')
  })

  it('keeps a past published date and clamps a future one to today', () => {
    const past = articleHtml(para(100), '<meta property="article:published_time" content="2021-03-04T10:00:00Z">')
    expect(parseSourceArticle(past, 'https://e.com/a', '2026-12-14').publishedDate).toBe('2021-03-04')
    const future = articleHtml(para(100), '<meta property="article:published_time" content="2027-06-01T10:00:00Z">')
    expect(parseSourceArticle(future, 'https://e.com/a', '2026-12-14').publishedDate).toBe('2026-12-14')
  })

  it('rejects a page with too little body text', () => {
    expect(() => parseSourceArticle(articleHtml('Short.'), 'https://e.com/a')).toThrow(SourceArticleError)
  })
})

describe('headingsOf', () => {
  it('reads atx headings only', () => {
    expect(headingsOf('# One\ntext\n## Two ##\n#### Four\n##### Five')).toEqual(['One', 'Two', 'Four'])
  })
})

describe('copiedPassages', () => {
  const source =
    'The IRS raised the annual gift tax exclusion this year so married couples can now give more to each child without filing a return, which changes estate planning for many families.'

  it('flags a verbatim run of COPY_RUN_WORDS or more words, as one passage', () => {
    const draft = `Here is our view. ${source} That is why we review gifts every December.`
    const out = copiedPassages(draft, source)
    expect(out).toHaveLength(1)
    expect(out[0].split(' ').length).toBeGreaterThanOrEqual(COPY_RUN_WORDS)
  })

  it('ignores case, punctuation and markdown links when matching', () => {
    const draft =
      'the irs RAISED the annual [gift tax exclusion](https://irs.gov) this year, so married couples can now give more!'
    expect(copiedPassages(draft, source)).toHaveLength(1)
  })

  it('passes shared short phrases and an original rewrite', () => {
    const draft =
      'This year the gift tax exclusion went up. Married couples can give each child more without a return, and that shifts how families plan their estates.'
    expect(copiedPassages(draft, source)).toEqual([])
  })
})
