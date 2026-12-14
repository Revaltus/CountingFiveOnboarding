import { isUrlPubliclyFetchable } from '@/lib/audit/ssrf-guard'
import { fetchLiveHtml } from '@/lib/onboarding/page-snapshot'
import { apex, hostOf, matchableApexes } from '@/lib/site-data/domains'
import { extractArticleMarkdown } from './html-to-markdown'
import { resolveImportDate } from './published-date'

// "Republish from URL": the source article an operator points a resource idea
// at. Fetched at idea creation (to validate + title it) and again at draft time
// (the audit stores no HTML, and a re-draft should read the current source).

export type SourceMode = 'own_site' | 'third_party'

export const MIN_SOURCE_WORDS = 150
// Source body sent to the drafter (~10k chars). Keeps a republish draft's input
// under REPUBLISH_INPUT_TOKEN_TARGET with the shared resource-writer prefix.
export const SOURCE_PROMPT_TOKENS = 2500
// A third-party republish fails the overlap check when it shares a run of this
// many words with the source (verbatim copying, not a shared phrase).
export const COPY_RUN_WORDS = 12

export class SourceArticleError extends Error {}

export interface SourceArticle {
  url: string
  title: string
  excerpt: string
  markdown: string
  headings: string[]
  // Original publish day, never in the future; today when the page has none.
  publishedDate: string
}

/** http(s) URL with no credentials or fragment, or null. */
export function normalizeSourceUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2000) return null
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password || !u.hostname.includes('.')) return null
  u.hash = ''
  return u.toString()
}

/** own_site when the source is on the client's website_url domain. */
export function sourceModeFor(sourceUrl: string, websiteUrl: string | null | undefined): SourceMode {
  const host = hostOf(sourceUrl)
  if (!host) return 'third_party'
  return matchableApexes(websiteUrl).includes(apex(host)) ? 'own_site' : 'third_party'
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

export function headingsOf(markdown: string): string[] {
  return markdown
    .split('\n')
    .map((l) => /^#{1,4}\s+(.+?)\s*#*$/.exec(l.trim())?.[1])
    .filter((h): h is string => !!h)
    .slice(0, 20)
}

// Images are dropped: the drafter sources its own (Pexels), and a third-party
// image is never ours to reuse.
function stripImages(markdown: string): string {
  return markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\n{3,}/g, '\n\n')
}

/** Pure part of fetchSourceArticle, for tests. Throws SourceArticleError. */
export function parseSourceArticle(html: string, url: string, today?: string): SourceArticle {
  const extracted = extractArticleMarkdown(html, { baseUrl: url })
  const markdown = stripImages(extracted.markdown).trim()
  if (countWords(markdown) < MIN_SOURCE_WORDS) {
    throw new SourceArticleError(
      "That page doesn't look like an article — couldn't find enough body text to work from."
    )
  }
  const title = extracted.extractedTitle.trim().slice(0, 200) || headingsOf(markdown)[0] || 'Untitled article'
  return {
    url,
    title,
    excerpt: extracted.extractedMetaFromHtml.trim().slice(0, 300),
    markdown,
    headings: headingsOf(markdown),
    publishedDate: resolveImportDate(html, today),
  }
}

/** SSRF-guarded fetch + extraction. Throws SourceArticleError with an operator-facing message. */
export async function fetchSourceArticle(url: string): Promise<SourceArticle> {
  if (!(await isUrlPubliclyFetchable(url))) {
    throw new SourceArticleError("That URL can't be fetched — check it's a public web address.")
  }
  const html = await fetchLiveHtml(url)
  if (!html) throw new SourceArticleError("Couldn't load that page — it may be down or blocking automated access.")
  return parseSourceArticle(html, url)
}

function words(text: string): string[] {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^a-z0-9$%'\s]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** Runs of `minWords`+ words the draft shares verbatim with the source (deduped, as text). */
export function copiedPassages(draft: string, source: string, minWords: number = COPY_RUN_WORDS): string[] {
  const src = words(source)
  const dst = words(draft)
  if (src.length < minWords || dst.length < minWords) return []
  const grams = new Set<string>()
  for (let i = 0; i + minWords <= src.length; i++) grams.add(src.slice(i, i + minWords).join(' '))
  const out: string[] = []
  let i = 0
  while (i + minWords <= dst.length) {
    if (!grams.has(dst.slice(i, i + minWords).join(' '))) {
      i++
      continue
    }
    let end = i + minWords
    while (end < dst.length && grams.has(dst.slice(end - minWords + 1, end + 1).join(' '))) end++
    out.push(dst.slice(i, end).join(' '))
    i = end
  }
  return out
}
