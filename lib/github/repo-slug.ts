// Operators paste repo identifiers in whatever shape GitHub showed them: a clone
// URL (`https://github.com/org/site.git`, `git@github.com:org/site.git`) or the
// browser URL. Reduce all of those to `name` / `owner/name` before validation —
// a stored `.git` suffix 404s every GitHub API call.
export function normalizeRepoInput(raw: string): string {
  let s = raw.trim()
  s = s.replace(/^git@github\.com:/i, '')
  s = s.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
  s = s.replace(/[?#].*$/, '')
  s = s.replace(/\/+$/, '')
  s = s.replace(/\.git$/i, '')
  return s
}
