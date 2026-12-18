import { generateMbpJson } from '@/lib/mbp/generate-json'
import {
  BACKGROUND_MEDIUM_PROVIDER_OPTIONS,
  FAST_MODEL,
  FAST_PROVIDER_OPTIONS,
  PUBLISHED_CONTENT_MODEL,
} from '@/lib/content/generation-tuning'
import { locateSpan, normalizeLockValue } from './facts'
import { anchorFor } from './lock-carry'
import { isLockKind, type ArticleLock, type LockKind } from './types'

const SUGGEST_TIMEOUT_MS = 110_000
const NEUTRALIZE_TIMEOUT_MS = 150_000
const DETAILS_TIMEOUT_MS = 30_000
const DETAILS_BODY_CHARS = 12_000

const SECTION_KINDS: LockKind[] = ['table', 'legal', 'quote']

// Lock candidates for an article: what an expert would not want changed when
// it is rewritten for each firm. Facts are short values and named terms
// (checked as "still present"); passages are copied byte for byte, so they are
// kept to the few sentences whose exact wording carries the meaning — too
// many and every client copy reads the same. Every suggestion is matched back
// to the body (markdown marks and quote styles ignored) and stored as the
// body's own text; the author confirms them before they protect anything.
export async function suggestLocks(body: string, ctx: { createdBy: string | null }): Promise<ArticleLock[]> {
  const prompt = `You review expert-written accounting and tax articles before they are reworded for many firms' websites. Another model will paraphrase the article; your locks are what it must keep exactly. Be thorough: missing a key fact is worse than suggesting one too many, and the author removes any they don't want.

FACTS — short values that must survive the rewrite. List every one of these:
- number / percent / currency: dollar amounts, limits, thresholds, rates, percentages, counts that define a rule ("65 percent", "$250,000", "four-part test" counts as a term, not a number)
- date: deadlines, tax years, effective dates, time periods ("after December 31, 2021", "five years")
- citation: code sections, regulations, forms, revenue procedures/rulings, notices, court cases, acts ("Section 41", "IRC §174", "Form 6765", "Treas. Reg. §1.41-4")
- source: named data sources and authorities ("IRS", "AICPA", "Tax Court")
- term: the named concepts the article's expertise rests on — named tests and each of their parts, defined terms, programs, elections, credits ("Permitted Purpose", "Process of Experimentation", "funded research", "shrink-back rule"). A term is a name a reader could look up, not an everyday phrase ("supporting documentation", "design-build" are not terms).
Copy each fact EXACTLY as worded in the article and keep it short: the value or name itself, not the sentence around it.

PASSAGES — copied word for word into every client copy. Only:
- table: markdown tables
- legal: statutory or regulatory wording, and the sentences that state a legal requirement, eligibility condition, definition or threshold where rewording could change what is required (one sentence each; at most 8 — pick the ones a reader's eligibility or compliance depends on)
- quote: direct quotations
Copy each passage exactly, one sentence (or one table) per entry.

Skip list counts ("3 tips"), step numbers and generic words.

Return JSON: {"facts":[{"text":"…","kind":"number|percent|currency|date|citation|source|term"}],"sections":[{"text":"…","kind":"table|legal|quote"}]}

ARTICLE:
${body}`

  type Raw = { facts: Array<{ text: string; kind: string }>; sections: Array<{ text: string; kind: string }> }
  const raw = await generateMbpJson<Raw>(
    prompt,
    (p) => {
      if (!p || typeof p !== 'object') return null
      const o = p as Partial<Raw>
      return { facts: Array.isArray(o.facts) ? o.facts : [], sections: Array.isArray(o.sections) ? o.sections : [] }
    },
    // Adaptive thinking spends from this budget too; a long article's list
    // (plus passages) must not be cut off mid-JSON.
    16_000,
    { task: 'content', stage: 'library', createdBy: ctx.createdBy },
    { model: PUBLISHED_CONTENT_MODEL, providerOptions: BACKGROUND_MEDIUM_PROVIDER_OPTIONS, timeoutMs: SUGGEST_TIMEOUT_MS },
  )
  if (!raw) return []
  return buildSuggestedLocks(body, raw)
}

// Turn the model's raw lists into locks on this body. Each quote is located in
// the body and stored as the body's exact text (quotes not in the body are
// dropped); "term" and other unknown kinds become "other"; repeats are dropped.
export function buildSuggestedLocks(
  body: string,
  raw: { facts: Array<{ text?: unknown; kind?: unknown }>; sections: Array<{ text?: unknown; kind?: unknown }> },
): ArticleLock[] {
  const out: ArticleLock[] = []
  const seen = new Set<string>()
  const push = (text: unknown, kind: unknown, lockType: ArticleLock['lockType']) => {
    if (typeof text !== 'string') return
    const exact = locateSpan(body, text)
    if (!exact) return
    let k: LockKind = isLockKind(kind) ? kind : 'other'
    if (lockType === 'section' && !SECTION_KINDS.includes(k)) k = 'legal'
    if (lockType === 'fact' && SECTION_KINDS.includes(k)) k = 'other'
    // A numeric kind that holds no single number is matched as text instead.
    let normalizedValue = lockType === 'fact' ? normalizeLockValue(exact, k) : null
    if (lockType === 'fact' && normalizedValue === null && (k === 'number' || k === 'percent' || k === 'currency')) {
      k = 'other'
      normalizedValue = null
    }
    const key = `${lockType}:${exact.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ lockType, kind: k, exactText: exact, normalizedValue, contextAnchor: anchorFor(body, exact) })
  }
  for (const f of raw.facts) push(f?.text, f?.kind, 'fact')
  for (const s of raw.sections) push(s?.text, s?.kind, 'section')
  return out
}

export interface NeutralizedArticle {
  title: string
  summary: string
  body: string
}

// Rewrite a client's post as a firm-neutral library article: remove every
// detail that identifies the client while keeping each fact, figure and
// citation exactly. The leak check runs on the result afterwards.
export async function neutralizeArticle(
  input: { title: string; body: string; clientDetails: string[] },
  ctx: { createdBy: string | null; sessionId: string },
): Promise<NeutralizedArticle | null> {
  const prompt = `This post was written for one accounting firm's website. Turn it into a firm-neutral article for a shared library, which will later be rewritten in other firms' voices.

Remove everything that identifies the original firm: its name, staff names, cities and neighbourhoods, phone numbers, emails, web addresses, its own client stories, and calls to action that name the firm. Replace them with neutral wording ("a firm", "your accountant", "contact a CPA") or drop the sentence when it only promoted the firm.
Keep every expert fact exactly as written: numbers, dollar amounts, percentages, dates, deadlines, tax-code citations, named data sources, tables and quotations.
Keep the structure (headings, lists, tables) and the expert substance. Do not add new facts or numbers.
Return markdown body only in "body" (no front matter, no H1).

These details identify the original firm and must not appear: ${input.clientDetails.join('; ') || '(none listed)'}

Return JSON: {"title":"…","summary":"one-sentence summary","body":"…markdown…"}

TITLE: ${input.title}

POST:
${input.body}`

  return generateMbpJson<NeutralizedArticle>(
    prompt,
    (p) => {
      if (!p || typeof p !== 'object') return null
      const o = p as Partial<NeutralizedArticle>
      if (typeof o.body !== 'string' || o.body.trim().length < 200) return null
      return {
        title: typeof o.title === 'string' && o.title.trim() ? o.title.trim() : input.title,
        summary: typeof o.summary === 'string' ? o.summary.trim() : '',
        body: o.body.trim(),
      }
    },
    12_000,
    { task: 'content', stage: 'library', sessionId: ctx.sessionId, createdBy: ctx.createdBy },
    { model: PUBLISHED_CONTENT_MODEL, providerOptions: BACKGROUND_MEDIUM_PROVIDER_OPTIONS, timeoutMs: NEUTRALIZE_TIMEOUT_MS },
  )
}

export interface SuggestedDetails {
  title: string
  summary: string
}

// Title + summary suggestions for the import form. The operator sees and edits
// both before importing, so this is a fast-tier helper. Returns null on any
// failure; the form just leaves the fields for the operator to fill.
export async function suggestDetails(
  input: { title: string; body: string },
  ctx: { createdBy: string | null },
): Promise<SuggestedDetails | null> {
  const prompt = `This is an expert-written article for accounting firms' websites.
Suggest a title (only if none is given) and a summary of one or two plain sentences (under 300 characters) saying what the article covers and who it helps. Use only what the article says: no new facts, numbers or claims, no firm names, no marketing language.

Return JSON: {"title":"…","summary":"…"}

GIVEN TITLE: ${input.title.trim() || '(none)'}

ARTICLE:
${input.body.slice(0, DETAILS_BODY_CHARS)}`

  return generateMbpJson<SuggestedDetails>(
    prompt,
    (p) => {
      if (!p || typeof p !== 'object') return null
      const o = p as Partial<SuggestedDetails>
      const summary = typeof o.summary === 'string' ? o.summary.trim() : ''
      if (!summary) return null
      return {
        title: typeof o.title === 'string' ? o.title.replace(/^#+\s*/, '').trim().slice(0, 300) : '',
        summary: summary.slice(0, 600),
      }
    },
    400,
    { task: 'content', stage: 'library', createdBy: ctx.createdBy },
    { model: FAST_MODEL, providerOptions: FAST_PROVIDER_OPTIONS, timeoutMs: DETAILS_TIMEOUT_MS },
  )
}
