import type { ArticleLock, LockKind } from './types'

// One numeric value found in prose. `normalized` is the canonical form both
// sides of the check compare: "$6,500" -> "6500", "12.5%" -> "12.5",
// "$1.2 million" -> "1200000".
export interface FoundNumber {
  raw: string
  normalized: string
  index: number
}

const SCALE: Record<string, number> = {
  thousand: 1e3, k: 1e3,
  million: 1e6, m: 1e6, mm: 1e6,
  billion: 1e9, b: 1e9, bn: 1e9,
  trillion: 1e12,
}

const NUMBER_RE =
  /(?<![\w.])[$€£]?\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s?(%|percent\b|thousand\b|million\b|billion\b|trillion\b|bn\b|mm\b|[kmb]\b)?/gi

function canonical(n: number): string {
  if (!Number.isFinite(n)) return ''
  const fixed = Number(n.toFixed(6))
  return String(fixed)
}

// Every number in the text. URLs, markdown link targets and image paths are
// skipped so a slug like /2026-tax-guide never counts as a fact.
export function extractNumbers(text: string): FoundNumber[] {
  const masked = text
    .replace(/\]\([^)]*\)/g, (m) => ' '.repeat(m.length))
    .replace(/https?:\/\/\S+/g, (m) => ' '.repeat(m.length))
    .replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length))
  const out: FoundNumber[] = []
  for (const m of masked.matchAll(NUMBER_RE)) {
    const intPart = m[1].replace(/,/g, '')
    const value = Number(m[2] ? `${intPart}.${m[2]}` : intPart)
    const unit = (m[3] ?? '').toLowerCase()
    const scaled = SCALE[unit] ? value * SCALE[unit] : value
    out.push({ raw: m[0].trim(), normalized: canonical(scaled), index: m.index ?? 0 })
  }
  return out
}

export function normalizeText(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

const NUMERIC_KINDS: LockKind[] = ['number', 'percent', 'currency']

// Canonical value stored with a lock. Numeric kinds keep their number; every
// other kind is matched on its normalized text, so it stores null.
export function normalizeLockValue(exactText: string, kind: LockKind): string | null {
  if (!NUMERIC_KINDS.includes(kind)) return null
  const nums = extractNumbers(exactText)
  return nums.length === 1 ? nums[0].normalized : null
}

// Does the text still carry this lock?
//  - section: the exact text, byte for byte (outer whitespace aside).
//  - numeric fact: the same canonical number appears anywhere.
//  - other fact (date, citation, named source): the same words, ignoring case,
//    curly quotes and spacing.
export function lockPresent(lock: ArticleLock, text: string): boolean {
  if (lock.lockType === 'section') return text.includes(lock.exactText.trim())
  if (lock.normalizedValue !== null && NUMERIC_KINDS.includes(lock.kind)) {
    return extractNumbers(text).some((n) => n.normalized === lock.normalizedValue)
  }
  return normalizeText(text).includes(normalizeText(lock.exactText))
}

// Short excerpt around a position, for reports.
export function excerptAt(text: string, index: number, radius = 60): string {
  const start = Math.max(0, index - radius)
  const end = Math.min(text.length, index + radius)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`
}

function foldChar(c: string): string {
  if (c === '‘' || c === '’') return "'"
  if (c === '“' || c === '”') return '"'
  if (c === '–' || c === '—') return '-'
  if (c === ' ') return ' '
  const lower = c.toLowerCase()
  return lower.length === 1 ? lower : c
}

// Normalized text plus, for each normalized char, its index in the original.
// Markdown emphasis/code marks and backslash escapes are dropped, quotes and
// dashes folded, case lowered and whitespace runs collapsed.
function foldWithMap(text: string): { folded: string; map: number[] } {
  let folded = ''
  const map: number[] = []
  let prevSpace = false
  for (let i = 0; i < text.length; i++) {
    const raw = text[i]
    if (raw === '*' || raw === '_' || raw === '`') continue
    if (raw === '\\' && i + 1 < text.length && /[^\w\s]/.test(text[i + 1])) continue
    let c = foldChar(raw)
    if (/\s/.test(c)) {
      if (prevSpace) continue
      c = ' '
      prevSpace = true
    } else {
      prevSpace = false
    }
    folded += c
    map.push(i)
  }
  return { folded, map }
}

// Find a quote of the body the way a model writes it: without the markdown
// marks (**bold**, 1\. escapes), with straight quotes or other spacing.
// Returns the body's own text for that span, so a lock stores what the
// article really says, or null when it isn't in the body.
export function locateSpan(body: string, quote: string): string | null {
  const q = quote.trim()
  if (!q) return null
  if (body.includes(q)) return q
  const { folded: fb, map } = foldWithMap(body)
  const fq = foldWithMap(q).folded.trim()
  if (fq.length < 2) return null
  const at = fb.indexOf(fq)
  if (at < 0) return null
  const span = body.slice(map[at], map[at + fq.length - 1] + 1).trim()
  return span || null
}
