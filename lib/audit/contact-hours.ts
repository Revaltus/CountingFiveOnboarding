// Deterministic fax-number and business-hours extraction for the audit's
// business signals and the audit→session draft. Pure; never throws.

export interface OpeningHoursSpec {
  dayOfWeek: string[]
  opens: string
  closes: string
}

const PHONE_SRC = String.raw`\+?1?\s?[(\-.]?\d{3}[)\-.\s]\s?\d{3}[-.\s]\d{4}`
const FAX_RE = new RegExp(String.raw`\bfax(?:\s*(?:number|no\.?|#))?\s*[:\-–—]?\s*(${PHONE_SRC})`, 'gi')

/**
 * Phone numbers labelled "Fax" in the given text. A combined label
 * ("Phone/Fax", "Tel & Fax") marks the firm's main line, returned as `shared`.
 */
export function extractFaxes(text: string): { dedicated: string[]; shared: string[] } {
  const dedicated: string[] = []
  const shared: string[] = []
  for (const m of text.matchAll(FAX_RE)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 6), m.index)
    ;(/(?:\/|&|\band)\s*$/i.test(before) ? shared : dedicated).push(m[1].trim())
  }
  return { dedicated, shared }
}

/** Digits-only key so "(555) 123-4567" and "555.123.4567" compare equal. */
export function phoneKey(phone: string): string {
  const d = phone.replace(/\D/g, '')
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d
}

const DAY = String.raw`(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?`
const DAYS = String.raw`${DAY}(?:\s*(?:-|–|—|to|through|thru|&|and|,)\s*${DAY})*`
const TIME = String.raw`(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|noon)`
const RANGE = String.raw`(?:${TIME}\s*(?:-|–|—|to)\s*${TIME}|closed|by appointment(?: only)?)`
const HOURS_LINE_RE = new RegExp(String.raw`\b(${DAYS})\s*[:,]?\s*(${RANGE})`, 'gi')

/** "Monday – Friday: 8:00 am – 5:00 pm" style lines found in free text. */
export function extractHoursLines(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(HOURS_LINE_RE)) {
    // A bare time range with no am/pm and no colon is too ambiguous (e.g. "Mon 1-2").
    if (!/[ap]\.?m|:|noon|closed|appointment/i.test(m[2])) continue
    out.push(`${m[1].trim()}: ${m[2].trim()}`.replace(/\s+/g, ' '))
  }
  return out
}

/** Display form for schema `locations[].hours`: { "Monday – Friday": "8:00 am – 5:00 pm" }. */
export function hoursLinesToRecord(lines: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of lines) {
    const m = line.match(new RegExp(String.raw`^\s*(${DAYS})\s*[:,]?\s*(.+)$`, 'i'))
    if (!m) continue
    const day = m[1].trim()
    if (!(day in out)) out[day] = m[2].trim()
  }
  return out
}

const SCHEMA_DAYS: Record<string, string> = {
  mo: 'Monday', tu: 'Tuesday', we: 'Wednesday', th: 'Thursday', fr: 'Friday', sa: 'Saturday', su: 'Sunday',
}
const DAY_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function normalizeDay(raw: string): string | null {
  const v = raw.replace(/^https?:\/\/schema\.org\//i, '').trim().toLowerCase()
  return SCHEMA_DAYS[v.slice(0, 2)] ?? null
}

function normalizeTime(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})/)
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null
}

function expandDays(token: string): string[] {
  const [a, b] = token.split('-').map((t) => normalizeDay(t))
  if (!a) return []
  if (!b) return [a]
  const i = DAY_ORDER.indexOf(a)
  const j = DAY_ORDER.indexOf(b)
  return i <= j ? DAY_ORDER.slice(i, j + 1) : [...DAY_ORDER.slice(i), ...DAY_ORDER.slice(0, j + 1)]
}

/** schema.org `openingHours` text form, e.g. "Mo-Fr 08:00-17:00" or "Mo,We 09:00-12:00". */
export function parseOpeningHoursText(value: string): OpeningHoursSpec | null {
  const m = value.trim().match(/^([A-Za-z,\- ]+?)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/)
  if (!m) return null
  const days = m[1].split(',').flatMap((t) => expandDays(t.trim()))
  const opens = normalizeTime(m[2])
  const closes = normalizeTime(m[3])
  if (!days.length || !opens || !closes) return null
  return { dayOfWeek: days, opens, closes }
}

/** schema.org `openingHoursSpecification` entry (single object). */
export function parseOpeningHoursSpecification(node: unknown): OpeningHoursSpec | null {
  if (!node || typeof node !== 'object') return null
  const o = node as Record<string, unknown>
  const rawDays = Array.isArray(o.dayOfWeek) ? o.dayOfWeek : [o.dayOfWeek]
  const days = rawDays.filter((d): d is string => typeof d === 'string').map(normalizeDay).filter((d): d is string => !!d)
  const opens = normalizeTime(o.opens)
  const closes = normalizeTime(o.closes)
  if (!days.length || !opens || !closes) return null
  return { dayOfWeek: days, opens, closes }
}

function to12h(t: string): string {
  const [h, m] = t.split(':').map(Number)
  const suffix = h % 24 >= 12 ? 'pm' : 'am'
  const hh = h % 12 === 0 ? 12 : h % 12
  return m ? `${hh}:${String(m).padStart(2, '0')} ${suffix}` : `${hh} ${suffix}`
}

function dayLabel(days: string[]): string {
  if (days.length === 1) return days[0]
  const idx = days.map((d) => DAY_ORDER.indexOf(d))
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1)
  return contiguous ? `${days[0]} – ${days[days.length - 1]}` : days.join(', ')
}

/** Display record built from structured specs. */
export function openingHoursToRecord(specs: OpeningHoursSpec[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of specs) {
    const label = dayLabel(s.dayOfWeek)
    if (!(label in out)) out[label] = `${to12h(s.opens)} – ${to12h(s.closes)}`
  }
  return out
}

/** Merge specs that share the same day list + times. */
export function dedupeOpeningHours(specs: OpeningHoursSpec[]): OpeningHoursSpec[] {
  const seen = new Set<string>()
  return specs.filter((s) => {
    const k = `${s.dayOfWeek.join(',')}|${s.opens}|${s.closes}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}
