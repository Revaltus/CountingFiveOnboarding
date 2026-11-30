// content/lastmod.json in a client repo: when each page/post's TEXT last changed.
// The template (2026.09.16+) reads it for sitemap <lastmod> and JSON-LD
// dateModified; a file with no entry gets no date at all, never the build time.
// PURE module — the GitHub I/O lives in lastmod-repo.ts.

export const LASTMOD_PATH = 'content/lastmod.json'

export interface LastmodFile {
  version: 1
  files: Record<string, string>
}

export interface ChangedPath {
  path: string
  status: string
  previousPath?: string
}

// GitHub compare statuses whose file text differs from main.
const STAMP_STATUSES = new Set(['added', 'modified', 'renamed', 'copied', 'changed'])
const TRACKED = /^content\/(pages|posts)\/[^/]+\.md$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

export function isTrackedContentPath(path: string): boolean {
  return TRACKED.test(path)
}

// Unreadable or invalid input → an empty manifest (the next write rebuilds it).
export function parseLastmodFile(text: string | null): LastmodFile {
  const empty: LastmodFile = { version: 1, files: {} }
  if (!text) return empty
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return empty
  }
  if (!data || typeof data !== 'object') return empty
  const { version, files } = data as { version?: unknown; files?: unknown }
  if (version !== 1 || !files || typeof files !== 'object' || Array.isArray(files)) return empty
  const out: Record<string, string> = {}
  for (const [p, v] of Object.entries(files as Record<string, unknown>)) {
    if (isTrackedContentPath(p) && typeof v === 'string' && ISO.test(v)) out[p] = v
  }
  return { version: 1, files: out }
}

// Stamp `now` on every added/modified/renamed page or post; drop removed ones.
// Returns null when nothing tracked changed (so no commit is needed).
export function applyChangesToLastmod(
  current: LastmodFile,
  changes: ChangedPath[],
  now: Date
): LastmodFile | null {
  const files = { ...current.files }
  const iso = now.toISOString()
  let touched = false
  for (const c of changes) {
    if (c.previousPath && isTrackedContentPath(c.previousPath) && c.previousPath in files) {
      delete files[c.previousPath]
      touched = true
    }
    if (!isTrackedContentPath(c.path)) continue
    if (c.status !== 'removed' && !STAMP_STATUSES.has(c.status)) continue
    if (c.status === 'removed') {
      if (c.path in files) {
        delete files[c.path]
        touched = true
      }
      continue
    }
    files[c.path] = iso
    touched = true
  }
  return touched ? { version: 1, files } : null
}

export function serializeLastmodFile(file: LastmodFile): string {
  const sorted: Record<string, string> = {}
  for (const k of Object.keys(file.files).sort()) sorted[k] = file.files[k]
  return JSON.stringify({ version: 1, files: sorted }, null, 2) + '\n'
}

// Map a tracked content path to its public URL path, or null for posts when the
// blog path is unknown. content/pages/home.md → '/'; a--b.md → '/a/b'.
export function contentPathToUrlPath(path: string, blogPath: string): string | null {
  const m = /^content\/(pages|posts)\/([^/]+)\.md$/.exec(path)
  if (!m) return null
  const slug = m[2]
  if (m[1] === 'posts') return `${blogPath.replace(/\/$/, '')}/${slug}`
  if (slug === 'home') return '/'
  return `/${slug.replace(/--/g, '/')}`
}
