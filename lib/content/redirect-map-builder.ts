import type { SessionSchema } from '@/types/session-schema'
import { toSitePath } from './url-path'
import { normalizeRedirectSource, sanitizeRedirectsCsv } from '@/lib/editor/redirects'

type CurrentSitemapEntry = NonNullable<SessionSchema['current_sitemap']>[number]

type ConfirmedSitemapEntry = {
  url: string
  title: string
  parent?: string
  status?: string  // 'new' | 'update' | 'existing' | 'redirect' | 'consolidate'
  movedFrom?: string
}

export type RedirectIssue = {
  severity: 'error' | 'warning'
  oldUrl: string
  reason: string
}

export type RedirectsResult = {
  csv: string
  issues: RedirectIssue[]
}

function csvEscape(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

const COMMENT_HEADER =
  '# This file controls 301 redirects for the live site.\n' +
  '# Edit, add, or remove rows; changes take effect on the next `npm run build` (or `npm run dev`).\n' +
  '# Format: old_url,new_url,status_code,reason\n' +
  '# Lines starting with # are ignored by the Next.js redirect loader.\n'

const CSV_HEADER = 'old_url,new_url,status_code,reason\n'

// Normalize a sitemap URL to a comparable site path. toSitePath strips the
// origin (so https://host/contact and /contact match), drops trailing prose
// ("/contact (merge into contact page)"), and trims trailing slashes.
const sanitizeUrl = toSitePath

// The redirect SOURCE as Next.js needs it: a root-relative path with no
// ?query or #hash (Next's build rejects either, and never matches on them).
// Old-site urls are stored absolute (https://www.firm.com/about-us/), so keep
// only the path, case as the old site had it. The trailing slash is dropped:
// the template runs with trailingSlash: false, so Next 308s `/a/` to `/a`
// before custom redirects run and a `/a/` source never matches. Returns
// null when nothing redirectable is left: a WordPress `/?page_id=12` is just
// `/` (the home page), and an unparseable absolute url has no path.
function sourcePath(oldUrl: string): string | null {
  let path: string
  if (/^https?:\/\//i.test(oldUrl)) {
    try {
      path = new URL(oldUrl).pathname
    } catch {
      return null
    }
  } else {
    path = oldUrl.replace(/[?#].*$/, '')
    if (path && !path.startsWith('/')) path = `/${path}`
  }
  path = normalizeRedirectSource(path)
  return path && path !== '/' ? path : null
}

// Emit a CSV migration plan from the firm's current site to the new sitemap.
// Validates redirect targets against the confirmed sitemap and returns both
// the CSV and a list of issues. Warn-and-proceed: issues never block the CSV.
export function buildRedirectsCsv(
  currentSitemap: CurrentSitemapEntry[] | undefined,
  confirmedSitemap: ConfirmedSitemapEntry[] | undefined
): RedirectsResult {
  const header = COMMENT_HEADER + CSV_HEADER
  const issues: RedirectIssue[] = []

  if (!Array.isArray(currentSitemap) || currentSitemap.length === 0) {
    return { csv: header, issues }
  }

  // Build the set of valid destination URLs from the new sitemap.
  // Entries with status 'redirect' or 'consolidate' are themselves being
  // redirected away, so they are not valid landing pages.
  const validNewUrls = new Set<string>(
    (confirmedSitemap ?? [])
      .filter(e => !['redirect', 'consolidate'].includes(e.status ?? ''))
      .map(e => sanitizeUrl(e.url))
      .filter((u): u is string => !!u)
  )

  // Existing pages that moved under a parent hub: old path → new path.
  const movedTo = new Map<string, string>()
  for (const e of confirmedSitemap ?? []) {
    const from = e.movedFrom ? sanitizeUrl(e.movedFrom) : undefined
    const to = sanitizeUrl(e.url)
    if (from && to && from !== to) movedTo.set(from.toLowerCase(), to)
  }

  const rows: string[] = []

  for (const entry of currentSitemap) {
    // Skip entries that aren't redirect candidates (existing behaviour)
    if (!entry?.url) continue
    if (entry.live === false) continue

    const oldUrl = entry.url.trim()
    const newUrl = sanitizeUrl(entry.new_url) ?? movedTo.get((sanitizeUrl(oldUrl) ?? '').toLowerCase())

    const isRedirectAction =
      entry.action === 'redirect' || entry.action === 'consolidate'

    if (isRedirectAction) {
      // Error: action requires a destination but none was set
      if (!newUrl) {
        issues.push({
          severity: 'error',
          oldUrl,
          reason: `action '${entry.action}' but no new_url specified`,
        })
        continue // drop from CSV
      }

      // Error: destination set but it doesn't exist in the new sitemap
      if (!validNewUrls.has(newUrl)) {
        issues.push({
          severity: 'error',
          oldUrl,
          reason: `new_url '${entry.new_url}' does not exist in the new sitemap`,
        })
        continue // drop from CSV
      }

      // Never redirect a URL the new site still has a page at (Accord:
      // /services/outsourced-accounting was consolidated away while its page
      // shipped) — the redirect would shadow the page. Same for a self-redirect.
      const oldPath = sanitizeUrl(oldUrl)
      if (oldPath && (oldPath === newUrl || validNewUrls.has(oldPath))) {
        issues.push({
          severity: 'warning',
          oldUrl,
          reason:
            oldPath === newUrl
              ? `redirects to itself — dropped`
              : `marked '${entry.action}' but the new sitemap still has a page at ${oldPath} — redirect dropped so the page stays reachable`,
        })
        continue
      }

      const source = sourcePath(oldUrl)
      if (!source) {
        issues.push({
          severity: 'warning',
          oldUrl,
          reason: 'no path to redirect once the ?query / #hash is removed (Next.js cannot redirect on a query string) — row dropped',
        })
        continue
      }

      // Valid redirect row
      const reason =
        entry.action === 'consolidate'
          ? `consolidated into ${newUrl}`
          : 'redirected to new structure'

      rows.push(
        [csvEscape(source), csvEscape(newUrl), '301', csvEscape(reason)].join(',')
      )
    } else if (!validNewUrls.has(sanitizeUrl(oldUrl) ?? oldUrl)) {
      // 'keep' (or any other non-redirect action) whose URL doesn't appear in
      // the new sitemap. Phase I sometimes marks these 'keep' but still fills
      // new_url with where the content went — honor that intent as a redirect
      // instead of warning about a broken link.
      const source = sourcePath(oldUrl)
      if (newUrl && newUrl !== sanitizeUrl(oldUrl) && validNewUrls.has(newUrl) && !source) {
        issues.push({
          severity: 'warning',
          oldUrl,
          reason: 'no path to redirect once the ?query / #hash is removed (Next.js cannot redirect on a query string) — row dropped',
        })
      } else if (newUrl && newUrl !== sanitizeUrl(oldUrl) && validNewUrls.has(newUrl) && source) {
        rows.push(
          [csvEscape(source), csvEscape(newUrl), '301', csvEscape('content moved in new structure')].join(',')
        )
      } else {
        issues.push({
          severity: 'warning',
          oldUrl,
          reason: `old URL marked '${entry.action ?? 'keep'}' but not present in new sitemap — broken old link?`,
        })
      }
    }
  }

  // Belt and braces: no loops or self-redirects ever leave the builder. (An old
  // URL that is still a page in the new sitemap was already skipped above.)
  const csv = sanitizeRedirectsCsv(header + rows.join('\n') + (rows.length > 0 ? '\n' : ''))
  return { csv, issues }
}
