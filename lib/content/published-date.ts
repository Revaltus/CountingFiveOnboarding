// Publish-date helpers for the two post writers: imports keep the source
// article's original date; re-drafts keep the existing post's date.
import { load } from 'cheerio'
import type { Frontmatter } from '@/lib/editor/frontmatter'
import { isScheduled, isValidPostDate, todayInSiteTz } from './post-dates'

// The YYYY-MM-DD slice of an ISO-ish timestamp, when it is a real day.
function dayOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const day = raw.trim().slice(0, 10)
  return isValidPostDate(day) ? day : null
}

// JSON-LD can be one object, an array, or carry nodes under @graph.
function findDatePublished(node: unknown): string | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const d = findDatePublished(n)
      if (d) return d
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  const obj = node as Record<string, unknown>
  const own = dayOf(obj.datePublished)
  if (own) return own
  return findDatePublished(obj['@graph'])
}

/** Original publish day of an article page: og meta, then JSON-LD, then the first <time datetime>. */
export function extractPublishedDate(html: string): string | null {
  const $ = load(html)

  const meta = dayOf($('meta[property="article:published_time"]').first().attr('content'))
  if (meta) return meta

  for (const el of $('script[type="application/ld+json"]').toArray()) {
    try {
      const d = findDatePublished(JSON.parse($(el).text()))
      if (d) return d
    } catch {
      // Malformed JSON-LD: try the next block.
    }
  }

  return dayOf($('time[datetime]').first().attr('datetime'))
}

/** A re-draft keeps the existing post's valid date (quotes stripped); otherwise today in the site timezone. */
export function resolveRedraftDate(existing: Frontmatter | null | undefined): string {
  const raw = (existing?.fields.date ?? '').trim().replace(/^(["'])(.*)\1$/, '$2')
  return isValidPostDate(raw) ? raw : todayInSiteTz()
}

/** An import keeps the source's original day, but never a future one (that would hide the post); none means today. */
export function resolveImportDate(html: string, today: string = todayInSiteTz()): string {
  const extracted = extractPublishedDate(html)
  return extracted && !isScheduled(extracted, today) ? extracted : today
}
