import type { SessionSchema } from '@/types/session-schema'
import { activeTeam } from '@/lib/content/active-team'
import { excerptAt } from './facts'
import type { LeakMatch } from './types'

interface LeakTerm {
  term: string
  category: LeakMatch['category']
  pattern: RegExp
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Curly vs straight apostrophes and "&" vs "and" must not hide a match.
function canonicalText(s: string): string {
  return s.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"')
}

function wordPattern(term: string): RegExp {
  const body = canonicalText(term.trim())
    .split(/\s*(?:&|\band\b)\s*/i)
    .map((part) => escapeRe(part).replace(/\s+/g, '\\s+'))
    .join('\\s*(?:&|and)\\s*')
  return new RegExp(`(?<![\\w])${body}(?![\\w])`, 'i')
}

// Digits only, so "(555) 123-4567" and "555.123.4567" match each other.
function phoneDigits(s: string): string {
  const d = s.replace(/\D/g, '')
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d
}

function phonePattern(digits: string): RegExp {
  const parts = digits.split('').map(escapeRe)
  return new RegExp(`(?<!\\d)(?:\\+?1[\\s.-]?)?${parts.join('[\\s().-]*')}(?!\\d)`)
}

function hostOf(url: string | undefined | null): string | null {
  if (!url) return null
  try {
    const u = new URL(/^https?:\/\//.test(url) ? url : `https://${url}`)
    return u.hostname.replace(/^www\./, '').toLowerCase() || null
  } catch {
    return null
  }
}

// Strip a trailing legal suffix so "Smith & Co., LLC" also matches "Smith & Co".
function firmVariants(name: string): string[] {
  const base = name.trim()
  const stripped = base
    .replace(/[,\s]+(llc|llp|lllp|pllc|pllp|plc|pc|p\.c\.|inc\.?|ltd\.?|co\.?|corp\.?|cpas?|pa|p\.a\.|ps|p\.s\.)$/i, '')
    .replace(/[,\s]+(cpas?|&\s*co\.?|and company)$/i, '')
    .trim()
  return [...new Set([base, stripped].filter((s) => s.length >= 3))]
}

// Everything that identifies this client: firm name, people, cities, phone
// numbers, emails and its domain.
export function leakTerms(schema: SessionSchema, websiteUrl: string | null): LeakTerm[] {
  const terms: LeakTerm[] = []
  const add = (term: string | undefined | null, category: LeakMatch['category']) => {
    const t = typeof term === 'string' ? term.trim() : ''
    if (t.length < 3) return
    if (terms.some((x) => x.term.toLowerCase() === t.toLowerCase() && x.category === category)) return
    terms.push({ term: t, category, pattern: wordPattern(t) })
  }

  if (schema.business?.name) for (const v of firmVariants(schema.business.name)) add(v, 'firm')

  for (const m of activeTeam(schema)) add(m.name, 'person')
  const c = schema.contact
  if (c?.firstName && c?.lastName) add(`${c.firstName} ${c.lastName}`, 'person')

  for (const l of Array.isArray(schema.locations) ? schema.locations : []) {
    if (!l || typeof l !== 'object') continue
    add(l.city, 'city')
    if (l.email) add(l.email, 'email')
    const d = typeof l.phone === 'string' ? phoneDigits(l.phone) : ''
    if (d.length === 10) terms.push({ term: l.phone, category: 'phone', pattern: phonePattern(d) })
  }
  for (const a of Array.isArray(schema.business?.serviceAreas) ? schema.business.serviceAreas : []) {
    if (a && typeof a === 'object') add(a.city, 'city')
  }
  if (c?.email) add(c.email, 'email')
  const cd = typeof c?.phone === 'string' ? phoneDigits(c.phone) : ''
  if (cd.length === 10 && !terms.some((t) => t.category === 'phone' && phoneDigits(t.term) === cd)) {
    terms.push({ term: c!.phone, category: 'phone', pattern: phonePattern(cd) })
  }

  for (const host of [hostOf(websiteUrl), hostOf(schema.websiteUrl)]) {
    if (host) add(host, 'domain')
  }
  return terms
}

// Client details still present in a neutralized draft. Empty = clean.
export function findLeaks(text: string, terms: LeakTerm[]): LeakMatch[] {
  const out: LeakMatch[] = []
  const canon = canonicalText(text)
  for (const t of terms) {
    const m = t.pattern.exec(canon)
    if (m) out.push({ term: t.term, category: t.category, excerpt: excerptAt(canon, m.index) })
  }
  return out
}
