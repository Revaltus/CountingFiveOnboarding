import { describe, it, expect } from 'vitest'
import {
  sortForSpread,
  blockedPaths,
  blocksFutureDates,
  parseEvery,
  pathsToReload,
  everyNDaysFor,
  previewDates,
  scheduledBadgeLabel,
} from './post-dates-dialog-logic'

const TODAY = '2026-12-02'

describe('scheduledBadgeLabel', () => {
  it('omits the year in the current year', () =>
    expect(scheduledBadgeLabel('2026-12-15', TODAY)).toBe('Scheduled · Dec 15'))
  it('adds the year when it differs', () =>
    expect(scheduledBadgeLabel('2027-01-05', TODAY)).toBe('Scheduled · Jan 5, 2027'))
})

describe('everyNDaysFor', () => {
  it('days', () => expect(everyNDaysFor(3, 'days')).toBe(3))
  it('weeks multiply by 7', () => expect(everyNDaysFor(2, 'weeks')).toBe(14))
  it('rejects 0, fractions, NaN', () => {
    expect(everyNDaysFor(0, 'days')).toBeNull()
    expect(everyNDaysFor(1.5, 'days')).toBeNull()
    expect(everyNDaysFor(NaN, 'weeks')).toBeNull()
  })
})

describe('previewDates', () => {
  it('set: same date for all', () =>
    expect(previewDates({ mode: 'set', start: '2026-12-10', every: 1, unit: 'days' }, 2)).toEqual([
      '2026-12-10',
      '2026-12-10',
    ]))
  it('spread by weeks', () =>
    expect(previewDates({ mode: 'spread', start: '2026-12-10', every: 1, unit: 'weeks' }, 3)).toEqual([
      '2026-12-10',
      '2026-12-17',
      '2026-12-24',
    ]))
  it('empty for invalid start, bad step, or no selection', () => {
    expect(previewDates({ mode: 'spread', start: '', every: 1, unit: 'days' }, 3)).toEqual([])
    expect(previewDates({ mode: 'spread', start: '2026-02-30', every: 1, unit: 'days' }, 3)).toEqual([])
    expect(previewDates({ mode: 'spread', start: '2026-12-10', every: 0, unit: 'days' }, 3)).toEqual([])
    expect(previewDates({ mode: 'set', start: '2026-12-10', every: 1, unit: 'days' }, 0)).toEqual([])
  })
})

describe('blocksFutureDates', () => {
  it('blocks future dates on an old template', () =>
    expect(blocksFutureDates(['2026-12-03'], TODAY, false)).toBe(true))
  it('allows past/today on an old template', () =>
    expect(blocksFutureDates(['2026-12-02', '2026-01-01'], TODAY, false)).toBe(false))
  it('allows future dates when supported', () =>
    expect(blocksFutureDates(['2027-01-01'], TODAY, true)).toBe(false))
})

describe('blockedPaths / pathsToReload / parseEvery', () => {
  it('blocks selected dirty paths only', () =>
    expect(blockedPaths(['a', 'b', 'c'], new Set(['b', 'x']))).toEqual(['b']))
  it('reloads cached, non-dirty updated paths', () =>
    expect(pathsToReload(['a', 'b', 'c'], new Set(['a', 'b']), new Set(['b']))).toEqual(['a']))
  it('parseEvery', () => {
    expect(parseEvery('')).toBeNaN()
    expect(parseEvery('3')).toBe(3)
  })
})

describe('sortForSpread', () => {
  it('orders oldest date first, then path, with empty dates last', () => {
    const posts = [
      { path: 'c', date: '2026-03-01' },
      { path: 'e', date: '' },
      { path: 'b', date: '2025-01-01' },
      { path: 'a', date: '2026-03-01' },
    ]
    expect(sortForSpread(posts).map((p) => p.path)).toEqual(['b', 'a', 'c', 'e'])
    expect(posts[0].path).toBe('c')
  })
})
