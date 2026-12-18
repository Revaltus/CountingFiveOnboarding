import { generateMbpJson } from '@/lib/mbp/generate-json'
import {
  BACKGROUND_MEDIUM_PROVIDER_OPTIONS,
  FAST_MODEL,
  FAST_PROVIDER_OPTIONS,
  PUBLISHED_CONTENT_MODEL,
} from '@/lib/content/generation-tuning'
import { normalizeLockValue } from './facts'
import { anchorFor } from './lock-carry'
import { isLockKind, type ArticleLock, type LockKind } from './types'

const SUGGEST_TIMEOUT_MS = 90_000
const NEUTRALIZE_TIMEOUT_MS = 150_000
const DETAILS_TIMEOUT_MS = 30_000
const DETAILS_BODY_CHARS = 12_000

const SECTION_KINDS: LockKind[] = ['table', 'legal', 'quote']

// Lock candidates for an article: the specific facts an expert would not want
// changed. Every suggestion is verified to occur verbatim in the body; the
// author confirms them before they protect anything (ask-then-lock).
export async function suggestLocks(body: string, ctx: { createdBy: string | null }): Promise<ArticleLock[]> {
  const prompt = `You review expert-written accounting articles before they are rewritten for many firms' websites.
List the key facts in the ARTICLE that must not change when it is reworded: specific numbers, dollar amounts, percentages, dates and deadlines, tax-code or regulation citations (e.g. "IRC §179", "Rev. Proc. 2025-32"), and named sources of data (e.g. "IRS Data Book", "AICPA").
Copy each fact EXACTLY as it appears in the article, keeping it as short as possible: the value itself, not the sentence around it ("$15,750", not "The deduction is $15,750").
Separately, list passages that must be copied word for word: markdown tables, legal disclaimers or statutory wording, and direct quotations. Copy each passage exactly.
Skip trivial numbers like list counts ("3 tips") and step numbers.

Return JSON: {"facts":[{"text":"…","kind":"number|percent|currency|date|citation|source"}],"sections":[{"text":"…","kind":"table|legal|quote"}]}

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
    4000,
    { task: 'content', stage: 'library', createdBy: ctx.createdBy },
    { model: PUBLISHED_CONTENT_MODEL, providerOptions: BACKGROUND_MEDIUM_PROVIDER_OPTIONS, timeoutMs: SUGGEST_TIMEOUT_MS },
  )
  if (!raw) return []

  const out: ArticleLock[] = []
  const seen = new Set<string>()
  const push = (text: unknown, kind: unknown, lockType: ArticleLock['lockType']) => {
    if (typeof text !== 'string') return
    const exact = text.trim()
    if (!exact || !body.includes(exact)) return
    const k: LockKind = isLockKind(kind) ? kind : 'other'
    if (lockType === 'section' && !SECTION_KINDS.includes(k)) return
    const key = `${lockType}:${exact}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      lockType,
      kind: k,
      exactText: exact,
      normalizedValue: lockType === 'fact' ? normalizeLockValue(exact, k) : null,
      contextAnchor: anchorFor(body, exact),
    })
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
