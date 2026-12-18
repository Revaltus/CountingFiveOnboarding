import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/mbp/generate-json', () => ({ generateMbpJson: vi.fn() }))

import { buildSuggestedLocks } from './ai'
import { locateSpan } from './facts'

const BODY = `For construction companies, the **Section 41** R&D tax credit is among the most underutilized incentives.

### 1\\. Permitted Purpose

To pass this test, a company is required to be developing either a new or improved business component.

If 65 percent of the costs are “qualified research expenses”, the credit applies.`

describe('locateSpan', () => {
  it('finds quotes without markdown marks, escapes, curly quotes or spacing differences', () => {
    expect(locateSpan(BODY, 'Section 41')).toBe('Section 41')
    expect(locateSpan(BODY, 'the Section 41 R&D tax credit')).toBe('the **Section 41** R&D tax credit')
    expect(locateSpan(BODY, '1. Permitted Purpose')).toBe('1\\. Permitted Purpose')
    expect(locateSpan(BODY, '"qualified research expenses"')).toBe('“qualified research expenses”')
    expect(locateSpan(BODY, 'a company is  required to be\ndeveloping')).toBe('a company is required to be developing')
    expect(locateSpan(BODY, 'not in the article')).toBeNull()
  })
})

describe('buildSuggestedLocks', () => {
  it('maps model output to body text, kinds and dedupes', () => {
    const locks = buildSuggestedLocks(BODY, {
      facts: [
        { text: 'Section 41', kind: 'citation' },
        { text: 'section 41', kind: 'citation' },
        { text: 'Permitted Purpose', kind: 'term' },
        { text: '65 percent', kind: 'percent' },
        { text: 'invented fact', kind: 'number' },
      ],
      sections: [{ text: 'To pass this test, a company is required to be developing either a new or improved business component.', kind: 'rule' }],
    })
    expect(locks.map((l) => [l.lockType, l.kind, l.exactText])).toEqual([
      ['fact', 'citation', 'Section 41'],
      ['fact', 'other', 'Permitted Purpose'],
      ['fact', 'percent', '65 percent'],
      ['section', 'legal', 'To pass this test, a company is required to be developing either a new or improved business component.'],
    ])
    expect(locks[2].normalizedValue).toBe('65')
  })
})
