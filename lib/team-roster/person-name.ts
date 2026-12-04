// Pure person-name matching shared by roster capture and content generation.

const CREDENTIAL_RE = /^(cpa|mba|esq|cfp|ea|jd|cma|cia|cfa|pfs|phd|ms|mst|llm)$/
const GENERATION_RE = /^(jr|sr|ii|iii|iv)$/

/** Matching key for a person. Ignores credentials and single-letter middle
 * initials ("Stephen P. Pryor, CPA" = "Stephen Pryor"), but keeps full middle
 * names and generational suffixes, so "Mary Ann Smith" ≠ "Mary Smith" and
 * "John Smith Jr." ≠ "John Smith Sr." — two people are never merged. */
export const normalizePersonName = (name: string): string => {
  const tokens = name
    .split(',')[0]
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !CREDENTIAL_RE.test(t))
  return tokens
    .filter((t, i) => i === 0 || i === tokens.length - 1 || t.length > 1 || GENERATION_RE.test(t))
    .join(' ')
}
