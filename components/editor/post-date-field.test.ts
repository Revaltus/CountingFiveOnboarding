import { describe, it, expect } from 'vitest'
import { formatPostDate, postDateEdit, postDateFieldState } from './post-date-field'

const TODAY = '2026-12-02'

describe('postDateFieldState', () => {
  it('formats days', () => expect(formatPostDate('2026-03-05')).toBe('Mar 5, 2026'))
  it('strips quotes for the picker', () => {
    expect(postDateFieldState('"2026-03-05"', '2026.09.17', TODAY).inputValue).toBe('2026-03-05')
  })
  it('past date: no note, no legacy', () => {
    const s = postDateFieldState('2026-03-05', '2026.09.17', TODAY)
    expect(s.scheduledNote).toBeNull()
    expect(s.legacyRaw).toBeNull()
  })
  it('future date on supporting template shows the note and no max', () => {
    const s = postDateFieldState('2026-12-25', '2026.09.17', TODAY)
    expect(s.scheduledNote).toBe('Scheduled — goes live Dec 25, 2026 (Eastern). Publishing now ships it hidden.')
    expect(s.max).toBeUndefined()
    expect(s.showFutureHelper).toBe(false)
  })
  it('old or unknown template caps at today and shows helper', () => {
    for (const v of ['2026.09.16', null]) {
      const s = postDateFieldState('2026-03-05', v, TODAY)
      expect(s.max).toBe(TODAY)
      expect(s.showFutureHelper).toBe(true)
    }
  })
  it('legacy non-ISO value: empty picker plus raw helper', () => {
    const s = postDateFieldState('"March 5, 2026"', '2026.09.17', TODAY)
    expect(s.inputValue).toBe('')
    expect(s.legacyRaw).toBe('March 5, 2026')
  })
  it('empty value: nothing extra', () => {
    const s = postDateFieldState('', '2026.09.17', TODAY)
    expect(s.inputValue).toBe('')
    expect(s.legacyRaw).toBeNull()
    expect(s.scheduledNote).toBeNull()
  })
})

describe('single quotes and clearing', () => {
  it('strips single quotes for the picker', () => {
    expect(postDateFieldState("'2026-03-05'", '2026.09.17', TODAY).inputValue).toBe('2026-03-05')
  })
  it('empty pick removes the key, a date sets it', () => {
    expect(postDateEdit('')).toEqual({ action: 'remove' })
    expect(postDateEdit('2026-03-05')).toEqual({ action: 'set', value: '2026-03-05' })
  })
})
