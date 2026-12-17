import { describe, expect, it } from 'vitest'
import type { SessionSchema } from '@/types/session-schema'
import { extractNumbers, lockPresent, normalizeLockValue } from './facts'
import { checkAdaptation, mbpNumberSet, sourceOverlap } from './adaptation-check'
import { findLeaks, leakTerms } from './leak-check'
import { anchorFor, carryLocks } from './lock-carry'
import { approvalBlockedReason, canTransition, contentActorsOf, needsReview, statusAfterEdit } from './workflow'
import type { ArticleLock } from './types'

const fact = (exactText: string, kind: ArticleLock['kind'] = 'currency'): ArticleLock => ({
  lockType: 'fact',
  kind,
  exactText,
  normalizedValue: normalizeLockValue(exactText, kind),
  contextAnchor: null,
})

describe('extractNumbers', () => {
  it('normalizes currency, commas, percents and scale words', () => {
    const n = extractNumbers('Save $6,500 or 12.5% — up to $1.2 million, and 3 steps.').map((x) => x.normalized)
    expect(n).toEqual(['6500', '12.5', '1200000', '3'])
  })
  it('ignores numbers inside link targets and URLs', () => {
    expect(extractNumbers('See [the guide](/resources/2026-tax-guide) at https://x.com/2025')).toEqual([])
  })
})

describe('lockPresent', () => {
  it('matches a numeric fact in a reshaped sentence', () => {
    expect(lockPresent(fact('$6,500'), 'The limit is now 6500 dollars for each filer.')).toBe(true)
    expect(lockPresent(fact('$6,500'), 'The limit is now $7,000.')).toBe(false)
  })
  it('matches a citation ignoring case and curly quotes', () => {
    const l: ArticleLock = { lockType: 'fact', kind: 'citation', exactText: 'IRC §179', normalizedValue: null, contextAnchor: null }
    expect(lockPresent(l, 'Under irc  §179, you may…')).toBe(true)
  })
  it('requires a section lock byte for byte', () => {
    const l: ArticleLock = { lockType: 'section', kind: 'legal', exactText: 'This is not tax advice.', normalizedValue: null, contextAnchor: null }
    expect(lockPresent(l, 'Intro. This is not tax advice. End')).toBe(true)
    expect(lockPresent(l, 'Intro. This is not Tax advice. End')).toBe(false)
  })
})

describe('checkAdaptation', () => {
  const source = 'The 2026 standard deduction is $15,750. About 42% of filers itemize. Penalties reach $250.'
  const locks = [fact('$15,750'), fact('42%', 'percent')]
  const schema = { business: { foundingYear: '1998', name: 'Smith CPA' } } as unknown as SessionSchema

  it('passes when locked facts survive and flags new unsupported numbers', () => {
    const r = checkAdaptation({
      sourceBody: source,
      locks,
      output: 'For 2026 the deduction sits at $15,750, and 42% itemize. We have served 300 clients since 1998.',
      mbpNumbers: mbpNumberSet(schema),
    })
    expect(r.passed).toBe(true)
    expect(r.missingLocks).toEqual([])
    expect(r.changedSourceNumbers).toEqual(['$250'])
    expect(r.unsupportedNewNumbers.map((n) => n.raw)).toEqual(['300'])
  })

  it('fails when a locked fact changes', () => {
    const r = checkAdaptation({ sourceBody: source, locks, output: 'The deduction is $16,000 and 42% itemize.', mbpNumbers: new Set() })
    expect(r.passed).toBe(false)
    expect(r.missingLocks.map((m) => m.exactText)).toEqual(['$15,750'])
  })

  it('does not flag small stylistic numbers', () => {
    const r = checkAdaptation({ sourceBody: source, locks: [], output: 'Here are 3 tips. Step 1: $15,750 and 42% and $250.', mbpNumbers: new Set() })
    expect(r.unsupportedNewNumbers).toEqual([])
  })
})

describe('sourceOverlap', () => {
  it('is 1 for an identical copy and low for a rewrite', () => {
    const s = 'the quick brown fox jumps over the lazy dog near the river bank today'
    expect(sourceOverlap(s, s)).toBe(1)
    expect(sourceOverlap(s, 'a completely different sentence about tax planning for small firms this year')).toBe(0)
  })
})

describe('leak check', () => {
  const schema = {
    business: { name: 'Korbey Lague PLLP', serviceAreas: [{ city: 'Minneapolis' }] },
    team: [{ name: 'Jane Doe' }, { name: 'Gone Person', teamDecision: 'remove' }],
    locations: [{ city: 'St. Paul', phone: '(651) 555-1234', email: 'info@kl.com' }],
    contact: { firstName: 'Ann', lastName: 'Lee', email: 'ann@kl.com', phone: '651-555-1234' },
  } as unknown as SessionSchema

  it('finds firm, people, city, phone and domain', () => {
    const terms = leakTerms(schema, 'https://www.korbeylague.com')
    const text = 'At Korbey Lague, Jane Doe in St. Paul answers 651.555.1234. Visit korbeylague.com.'
    const cats = findLeaks(text, terms).map((m) => m.category).sort()
    expect(cats).toEqual(['city', 'domain', 'firm', 'person', 'phone'])
  })
  it('is clean on neutral text and ignores removed team members', () => {
    const terms = leakTerms(schema, 'korbeylague.com')
    expect(findLeaks('Many firms help clients in their city. Gone Person', terms)).toEqual([])
  })
})

describe('lock carry', () => {
  it('carries present locks and drops changed ones', () => {
    const r = carryLocks([fact('$6,500'), fact('$1,000')], 'The cap is $6,500 now.')
    expect(r.carried.map((l) => l.exactText)).toEqual(['$6,500'])
    expect(r.dropped.map((l) => l.exactText)).toEqual(['$1,000'])
  })
  it('builds an anchor around the span', () => {
    expect(anchorFor('The cap is $6,500 now.', '$6,500')).toBe('The cap is ⟦$6,500⟧ now.')
    expect(anchorFor('nothing', '$6,500')).toBeNull()
  })
})

describe('workflow', () => {
  it('blocks self-approval by creator or editor', () => {
    const editors = contentActorsOf([
      { action: 'created', actor: 'a' },
      { action: 'locks_changed', actor: 'b' },
      { action: 'submitted', actor: 'c' },
      { action: 'details_changed', actor: 'd' },
    ])
    expect(approvalBlockedReason('a', { versionCreatedBy: 'a', editors })).not.toBeNull()
    expect(approvalBlockedReason('b', { versionCreatedBy: 'a', editors })).not.toBeNull()
    expect(approvalBlockedReason('c', { versionCreatedBy: 'a', editors })).toBeNull()
    expect(approvalBlockedReason('d', { versionCreatedBy: 'a', editors })).toBeNull()
  })
  it('moves status correctly', () => {
    expect(canTransition('draft', 'approved')).toBe(false)
    expect(canTransition('in_review', 'approved')).toBe(true)
    expect(statusAfterEdit('approved')).toBe('in_review')
    expect(statusAfterEdit('draft')).toBe('draft')
    expect(needsReview('2026-01-01', '2026-12-17')).toBe(true)
    expect(needsReview(null, '2026-12-17')).toBe(false)
  })
})

describe('leak check normalization', () => {
  it('matches curly apostrophes and & vs and', () => {
    const schema = { business: { name: "O'Brien & Sons" } } as unknown as SessionSchema
    const terms = leakTerms(schema, null)
    expect(findLeaks('Talk to O’Brien and Sons today.', terms).map((m) => m.category)).toEqual(['firm'])
  })
})
