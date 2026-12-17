import type { SessionSchema } from '@/types/session-schema'
import { excerptAt, extractNumbers, lockPresent } from './facts'
import type { ArticleLock } from './types'

// Small whole numbers ("3 steps", "Step 1", list counts) are stylistic, not
// facts, so a new one is never flagged.
const STYLISTIC_MAX = 10

export interface AdaptationCheckReport {
  // Hard failures: a locked fact or section that is missing or changed.
  missingLocks: Array<{ lockType: ArticleLock['lockType']; kind: ArticleLock['kind']; exactText: string }>
  // Warnings: unlocked source numbers that changed or vanished.
  changedSourceNumbers: string[]
  // Flags: numbers in the output that are neither in the source nor the MBP.
  unsupportedNewNumbers: Array<{ raw: string; excerpt: string }>
  // Share of the output's word 5-grams that also occur in the source (0–1).
  sourceOverlap: number
  passed: boolean
}

// Numbers the client's MBP legitimately contributes (founding year, staff
// count, street numbers, phone digits, years in business, …). Walks every
// string and number in the schema; `_meta` never contributes.
export function mbpNumberSet(schema: SessionSchema): Set<string> {
  const out = new Set<string>()
  const visit = (v: unknown, depth: number) => {
    if (depth > 8 || v === null || v === undefined) return
    if (typeof v === 'number') {
      for (const n of extractNumbers(String(v))) out.add(n.normalized)
    } else if (typeof v === 'string') {
      for (const n of extractNumbers(v)) out.add(n.normalized)
    } else if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1)
    } else if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) if (k !== '_meta') visit(x, depth + 1)
    }
  }
  visit(schema, 0)
  // Years in business derived from the founding year.
  const founded = Number(schema.business?.foundingYear)
  if (Number.isInteger(founded) && founded > 1800) {
    const now = new Date().getUTCFullYear()
    out.add(String(now - founded))
    out.add(String(now - founded - 1))
  }
  return out
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

function shingles(text: string, n = 5): Set<string> {
  const w = words(text)
  const out = new Set<string>()
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '))
  return out
}

// Share of the copy's 5-word runs that appear in the source. High overlap means
// near-duplicate copies across client sites.
export function sourceOverlap(source: string, output: string): number {
  const out = shingles(output)
  if (out.size === 0) return 0
  const src = shingles(source)
  let shared = 0
  for (const s of out) if (src.has(s)) shared++
  return Math.round((shared / out.size) * 1000) / 1000
}

// Overlap above this is reported as a duplicate-content warning (never a failure).
export const OVERLAP_WARN_THRESHOLD = 0.6

// The two-sided check run on every client copy of an approved article. Pure.
export function checkAdaptation(args: {
  sourceBody: string
  locks: ArticleLock[]
  output: string
  mbpNumbers: Set<string>
}): AdaptationCheckReport {
  const { sourceBody, locks, output, mbpNumbers } = args

  const missingLocks = locks
    .filter((l) => !lockPresent(l, output))
    .map((l) => ({ lockType: l.lockType, kind: l.kind, exactText: l.exactText }))

  const lockedValues = new Set(locks.map((l) => l.normalizedValue).filter((v): v is string => !!v))
  const sourceNums = extractNumbers(sourceBody)
  const sourceSet = new Set(sourceNums.map((n) => n.normalized))
  const outputNums = extractNumbers(output)
  const outputSet = new Set(outputNums.map((n) => n.normalized))

  const changedSourceNumbers = [
    ...new Set(
      sourceNums
        .filter((n) => !lockedValues.has(n.normalized) && !outputSet.has(n.normalized))
        .filter((n) => Number(n.normalized) > STYLISTIC_MAX)
        .map((n) => n.raw),
    ),
  ]

  const seen = new Set<string>()
  const unsupportedNewNumbers: AdaptationCheckReport['unsupportedNewNumbers'] = []
  for (const n of outputNums) {
    if (sourceSet.has(n.normalized) || mbpNumbers.has(n.normalized)) continue
    if (Number(n.normalized) <= STYLISTIC_MAX && Number.isInteger(Number(n.normalized))) continue
    if (seen.has(n.normalized)) continue
    seen.add(n.normalized)
    unsupportedNewNumbers.push({ raw: n.raw, excerpt: excerptAt(output, n.index) })
  }

  return {
    missingLocks,
    changedSourceNumbers,
    unsupportedNewNumbers,
    sourceOverlap: sourceOverlap(sourceBody, output),
    passed: missingLocks.length === 0,
  }
}

// Retry instruction listing what the first attempt broke.
export function lockRetryNotes(report: AdaptationCheckReport): string[] {
  return report.missingLocks.map((l) =>
    l.lockType === 'section'
      ? `locked passage missing or altered, copy it exactly: "${l.exactText}"`
      : `locked fact missing or changed, keep this exact value: "${l.exactText}"`,
  )
}
