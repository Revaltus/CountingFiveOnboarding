// Full-roster extraction from a firm's team listing page: EVERY person card,
// whether or not it has a photo or links to a bio. The page is reduced to an
// in-order token stream (images, headings, links, text) so the extractor sees
// which photo and which bio link belong to which name. Every URL and inline bio
// the model returns is checked against what the page actually contains.
import * as cheerio from 'cheerio'
import type { AnyNode } from 'domhandler'
import { normalizeUrl, sameDomain } from '@/lib/audit/crawl'
import { generateMbpJson } from '@/lib/mbp/generate-json'
import { FAST_MODEL, FAST_PROVIDER_OPTIONS } from '@/lib/content/generation-tuning'
import { isVerbatimSubstring } from '@/lib/onboarding/directives'
import { findBioPages } from '@/lib/team-photos/scrape-headshots'
import type { TokenContext } from '@/lib/content/token-usage'
import { normalizePersonName } from './person-name'

export { normalizePersonName }

export interface DirectoryCard {
  name: string
  title: string
  credentials: string[]
  photoUrl: string | null
  bioUrl: string | null
  inlineBio: string | null
  order: number
}

export interface PageTokens {
  stream: string
  imageUrls: Set<string>
  linkUrls: Set<string>
  text: string
}

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'form', 'nav', 'button', 'select'])
const BLOCK_TAGS = new Set(['div', 'p', 'li', 'section', 'article', 'figure', 'figcaption', 'ul', 'ol', 'br', 'tr', 'td', 'blockquote', 'aside', 'main'])
const SKIP_IMG_RE = /logo|icon|favicon|sprite|badge|banner|placeholder|spacer|pixel|1x1|loading|arrow|seal|award/i
const BG_URL_RE = /background(?:-image)?\s*:[^;]*url\(\s*['"]?([^'")]+)['"]?\s*\)/i
const STREAM_CAP = 60_000
const INLINE_BIO_MIN_WORDS = 20

function imageSrc($el: cheerio.Cheerio<AnyNode>): string | null {
  const direct = $el.attr('data-src') || $el.attr('data-lazy-src') || $el.attr('data-original') || $el.attr('src')
  if (direct && !direct.startsWith('data:')) return direct
  const srcset = $el.attr('data-srcset') || $el.attr('srcset')
  const first = srcset?.split(',')[0]?.trim().split(/\s+/)[0]
  return first && !first.startsWith('data:') ? first : null
}

/** In-order token stream of a page's main content. Pure. */
export function pageTokens(html: string, pageUrl: string): PageTokens {
  const $ = cheerio.load(html)
  // Site chrome only: a card's own <header>/<footer> inside the content stays.
  $(
    'body > header, body > footer, body > div > header, body > div > footer, [role="banner"], [role="contentinfo"], #main-header, #main-footer, .site-header, .site-footer',
  ).remove()
  let host = ''
  try {
    host = new URL(pageUrl).host
  } catch {
    // unparseable page URL: no same-domain links survive
  }
  const out: string[] = []
  const textParts: string[] = []
  const imageUrls = new Set<string>()
  const linkUrls = new Set<string>()

  const pushImage = (raw: string | null | undefined) => {
    if (!raw) return
    const abs = normalizeUrl(raw, pageUrl)
    if (!abs || SKIP_IMG_RE.test(abs)) return
    imageUrls.add(abs)
    out.push(` [IMG ${abs}] `)
  }

  const walk = (node: AnyNode) => {
    if (node.type === 'text') {
      const t = (node.data ?? '').replace(/\s+/g, ' ')
      if (t.trim()) {
        out.push(t)
        textParts.push(t)
      }
      return
    }
    if (node.type !== 'tag') return
    const tag = node.name.toLowerCase()
    if (SKIP_TAGS.has(tag)) return
    const $el = $(node)
    const bg = BG_URL_RE.exec($el.attr('style') ?? '')
    if (bg) pushImage(bg[1])
    if (tag === 'img') {
      pushImage(imageSrc($el))
      return
    }
    const heading = /^h([1-6])$/.exec(tag)
    let closer = ''
    if (heading) {
      out.push(`\n[H${heading[1]}] `)
      closer = '\n'
    } else if (tag === 'a') {
      const href = $el.attr('href')
      const abs = href && !/^(mailto:|tel:|#|javascript:)/i.test(href) ? normalizeUrl(href, pageUrl) : null
      if (abs && host && sameDomain(abs, host)) {
        linkUrls.add(abs)
        out.push(` [LINK ${abs}] `)
        closer = ' [/LINK] '
      }
    } else if (BLOCK_TAGS.has(tag)) {
      out.push('\n')
      closer = '\n'
    }
    for (const child of node.children) walk(child)
    if (closer) out.push(closer)
  }

  const root = $('main').first().length ? $('main').first() : $('body')
  for (const node of root.toArray()) walk(node)

  const stream = out
    .join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, STREAM_CAP)
  return { stream, imageUrls, linkUrls, text: textParts.join(' ') }
}

interface RawPerson {
  name?: unknown
  title?: unknown
  credentials?: unknown
  photo?: unknown
  bio_link?: unknown
  inline_bio?: unknown
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length

/** Validates the extractor's output against the page. Pure. */
export function validateCards(parsed: unknown, tokens: PageTokens, listingUrl: string): DirectoryCard[] | null {
  if (!parsed || typeof parsed !== 'object') return null
  const people = (parsed as { people?: unknown }).people
  if (!Array.isArray(people)) return null
  const listingKey = listingUrl.replace(/\/+$/, '')
  const seen = new Set<string>()
  const cards: DirectoryCard[] = []
  for (const raw of people as RawPerson[]) {
    if (!raw || typeof raw !== 'object') continue
    const name = str(raw.name).replace(/\s+/g, ' ')
    const key = normalizePersonName(name)
    if (!key || name.length > 80 || seen.has(key)) continue
    // The name must actually appear on the page — no invented people.
    if (!isVerbatimSubstring(name.split(',')[0], tokens.text)) continue
    seen.add(key)
    const photo = str(raw.photo)
    const bio = str(raw.bio_link)
    const inline = str(raw.inline_bio)
    cards.push({
      name: name.split(',')[0].trim(),
      title: str(raw.title).slice(0, 120),
      credentials: Array.isArray(raw.credentials)
        ? raw.credentials.map(str).filter((c) => c && c.length <= 20)
        : name.split(',').slice(1).map((c) => c.trim()).filter(Boolean),
      photoUrl: photo && tokens.imageUrls.has(photo) ? photo : null,
      bioUrl: bio && tokens.linkUrls.has(bio) && bio.replace(/\/+$/, '') !== listingKey ? bio : null,
      inlineBio:
        inline && wordCount(inline) >= INLINE_BIO_MIN_WORDS && isVerbatimSubstring(inline, tokens.text) ? inline : null,
      order: cards.length,
    })
  }
  // A link several cards share (one page with every bio, a "?member=" filter)
  // is nobody's own bio page.
  const linkCount = new Map<string, number>()
  for (const c of cards) if (c.bioUrl) linkCount.set(c.bioUrl, (linkCount.get(c.bioUrl) ?? 0) + 1)
  for (const c of cards) if (c.bioUrl && (linkCount.get(c.bioUrl) ?? 0) > 1) c.bioUrl = null
  return cards
}

/** Deterministic fallback: one card per bio-page link (name from the link's
 * heading/text or its image alt, photo from the link or its card). Pure. */
export function fallbackCards(html: string, listingUrl: string): DirectoryCard[] {
  const bioPages = new Set(findBioPages(html, listingUrl))
  if (!bioPages.size) return []
  const $ = cheerio.load(html)
  const cards: DirectoryCard[] = []
  const seen = new Set<string>()
  $('a[href]').each((_, el) => {
    const abs = normalizeUrl($(el).attr('href') ?? '', listingUrl)
    if (!abs || !bioPages.has(abs)) return
    const $a = $(el)
    const lines = $a
      .find('*')
      .addBack()
      .contents()
      .toArray()
      .filter((n) => n.type === 'text')
      .map((n) => $(n).text().replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    const heading = $a.find('h1,h2,h3,h4,h5,h6').first().text().replace(/\s+/g, ' ').trim()
    const name = heading || lines[0] || ($a.find('img').attr('alt') ?? '').trim()
    const title = lines.find((l) => l !== name && l.length <= 60) ?? ''
    const key = normalizePersonName(name)
    if (!key || name.length > 80 || seen.has(key) || /^(read|view|learn|more|bio)\b/i.test(name)) return
    seen.add(key)
    let $card = $a
    for (let i = 0; i < 3 && $card.find('img').length === 0; i++) $card = $card.parent()
    const imgs = $card.find('img')
    const src = imgs.length === 1 ? imageSrc(imgs.first()) : null
    const photoUrl = src ? normalizeUrl(src, listingUrl) : null
    cards.push({
      name: name.split(',')[0].trim(),
      title,
      credentials: name.split(',').slice(1).map((c) => c.trim()).filter(Boolean),
      photoUrl: photoUrl && !SKIP_IMG_RE.test(photoUrl) ? photoUrl : null,
      bioUrl: abs,
      inlineBio: null,
      order: cards.length,
    })
  })
  return cards
}

export function buildExtractionPrompt(stream: string, listingUrl: string): string {
  return `Below is the main content of an accounting firm's team page (${listingUrl}), in reading order.
[IMG url] is an image, [LINK url] ... [/LINK] is a link, [H2] etc. are headings.

List EVERY person shown on the page, in page order. Include people with no photo and people with no bio link. Do not include people only mentioned inside another person's bio, testimonial authors, or authors of blog posts.

For each person return:
- name: their name exactly as written, without credentials
- title: job title as written (e.g. "Partner"), or ""
- credentials: credential suffixes shown with the name (e.g. ["CPA","CFP"]), or []
- photo: the exact [IMG] url that is this person's headshot, or "" if they have none
- bio_link: the exact [LINK] url to this person's own bio/profile page, or "" if none
- inline_bio: if the page itself shows this person's bio paragraph(s) (not just a title), copy that text EXACTLY, character for character; otherwise ""

Return JSON only: {"people":[{"name":"","title":"","credentials":[],"photo":"","bio_link":"","inline_bio":""}]}

PAGE:
${stream}`
}

/** Every person card on one listing page: AI extraction, validated against the
 * page; the deterministic bio-link fallback when the call fails. */
export async function extractDirectory(
  html: string,
  listingUrl: string,
  ctx?: Pick<TokenContext, 'sessionId' | 'auditId'>,
): Promise<DirectoryCard[]> {
  const tokens = pageTokens(html, listingUrl)
  if (!tokens.stream) return []
  const cards = await generateMbpJson(
    buildExtractionPrompt(tokens.stream, listingUrl),
    (parsed) => validateCards(parsed, tokens, listingUrl),
    12_000,
    { task: 'onboarding', stage: 'onboarding', sessionId: ctx?.sessionId, auditId: ctx?.auditId },
    { model: FAST_MODEL, providerOptions: FAST_PROVIDER_OPTIONS, attempts: 2 },
  )
  return cards ?? fallbackCards(html, listingUrl)
}

const collapse = (s: string): string => s.replace(/[*_`#>]/g, ' ').replace(/\s+/g, ' ').trim()

/** Drops paragraphs that also appear on the homepage (site-wide banners and
 * announcements) from a captured bio. Every other line is kept unchanged. Pure. */
export function stripSiteChrome(markdown: string, homeText: string): string {
  const home = collapse(homeText)
  if (!home) return markdown
  return markdown
    .split(/\n{2,}/)
    .filter((para) => {
      const text = collapse(para.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1'))
      return text.length < 40 || !home.includes(text)
    })
    .join('\n\n')
}
