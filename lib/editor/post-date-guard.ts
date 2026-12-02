import { isScheduled, isValidPostDate, templateSupportsScheduling, todayInSiteTz } from '@/lib/content/post-dates'
import { splitFile } from './frontmatter'

const POST_PATH_RE = /^content\/(?:drafts\/)?posts\/[^/]+\.md$/

function readDate(content: string | null): string | null {
  if (content === null) return null
  const raw = splitFile(content).frontmatter?.fields.date
  if (raw === undefined) return null
  const v = raw.trim().replace(/^(["'])(.*)\1$/, '$2').trim()
  return v === '' ? null : v
}

/**
 * Write-time check for a post's frontmatter `date`. Returns a user-facing error
 * or null. Invalid dates are refused; a future date is refused when the site's
 * draft template cannot hide scheduled posts (an unchanged date stays editable).
 */
export function validatePostDateEdit(args: {
  path: string
  nextContent: string
  prevContent: string | null
  templateVersion: string | null
  today?: string
}): string | null {
  if (!POST_PATH_RE.test(args.path)) return null
  const next = readDate(args.nextContent)
  if (next === null) return null
  // Unchanged dates pass untouched, so legacy non-ISO dates stay saveable.
  if (next === readDate(args.prevContent)) return null
  if (!isValidPostDate(next)) {
    return `The post date "${next}" is not valid. Use a real calendar day in YYYY-MM-DD format, e.g. date: 2026-03-15.`
  }
  if (isScheduled(next, args.today ?? todayInSiteTz()) && !templateSupportsScheduling(args.templateVersion)) {
    return `A future post date (${next}) would publish immediately on this site's current template. Please update the site template to schedule posts, or use today's date or earlier.`
  }
  return null
}
