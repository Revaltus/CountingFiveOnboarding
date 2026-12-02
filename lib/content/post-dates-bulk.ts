// Pure rewrite of a post's frontmatter `date:` line. Text-level on purpose:
// every other frontmatter line (and the body) is left byte-for-byte untouched.
import { isScheduled } from '@/lib/content/post-dates'

const DATE_LINE_RE = /^date\s*:/
const TITLE_LINE_RE = /^title\s*:/

/** Replace or insert `date: YYYY-MM-DD` (unquoted). Without frontmatter, returns the content unchanged. */
export function setPostDate(content: string, date: string): string {
  const nl = content.includes('\r\n') ? '\r\n' : '\n'
  if (!content.startsWith('---' + nl)) return content
  const openEnd = 3 + nl.length
  const closeRe = /\r?\n---(?=\r?\n|$)/g
  closeRe.lastIndex = openEnd - nl.length
  const closeMatch = closeRe.exec(content)
  if (!closeMatch) return content
  const closeIdx = closeMatch.index
  const head = content.slice(0, openEnd)
  const fmRaw = content.slice(openEnd, closeIdx)
  const rest = content.slice(closeIdx)
  const lines = fmRaw === '' ? [] : fmRaw.split(nl)
  const newLine = `date: ${date}`

  const existing = lines.findIndex((l) => DATE_LINE_RE.test(l))
  if (existing >= 0) {
    lines[existing] = newLine
  } else {
    const titleIdx = lines.findIndex((l) => TITLE_LINE_RE.test(l))
    // Insert after the title's last continuation line (indented lines belong to it).
    let at = 0
    if (titleIdx >= 0) {
      at = titleIdx + 1
      while (at < lines.length && /^\s/.test(lines[at]!)) at++
    }
    lines.splice(at, 0, newLine)
  }
  return head + lines.join(nl) + rest
}

/** Drop changed posts whose date is scheduled: they are not live yet, so an IndexNow ping would hit a 404. */
export function dropScheduledPosts<T extends { path: string }>(
  changes: T[],
  dateByPath: ReadonlyMap<string, string>,
  today: string
): T[] {
  return changes.filter((c) => !isScheduled(dateByPath.get(c.path) ?? '', today))
}
