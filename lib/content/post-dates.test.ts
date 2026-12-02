import { describe, expect, it } from 'vitest'
import {
  SCHEDULING_MIN_TEMPLATE,
  isScheduled,
  isValidPostDate,
  spreadDates,
  templateSupportsScheduling,
  todayInSiteTz,
} from './post-dates'

describe('todayInSiteTz', () => {
  it('uses the site day when UTC is already tomorrow', () => {
    expect(todayInSiteTz(new Date('2026-12-02T03:00:00Z'))).toBe('2026-12-01')
  })
  it('uses the plan cases (EST and EDT)', () => {
    expect(todayInSiteTz(new Date('2026-12-03T03:00:00Z'))).toBe('2026-12-02')
    expect(todayInSiteTz(new Date('2026-07-01T05:00:00Z'))).toBe('2026-07-01')
  })
  it('matches the UTC day in the afternoon', () => {
    expect(todayInSiteTz(new Date('2026-12-02T15:00:00Z'))).toBe('2026-12-02')
  })
})

describe('isValidPostDate', () => {
  it('accepts a real day', () => expect(isValidPostDate('2026-02-28')).toBe(true))
  it('rejects impossible or malformed dates', () => {
    expect(isValidPostDate('2026-02-30')).toBe(false)
    expect(isValidPostDate('2026-2-3')).toBe(false)
    expect(isValidPostDate('2026-12-02T00:00')).toBe(false)
  })
})

describe('isScheduled', () => {
  it('is true only for valid dates after today', () => {
    expect(isScheduled('2026-12-03', '2026-12-02')).toBe(true)
    expect(isScheduled('2026-12-02', '2026-12-02')).toBe(false)
    expect(isScheduled('junk', '2026-12-02')).toBe(false)
  })
})

describe('spreadDates', () => {
  it('spreads across a year boundary', () => {
    expect(spreadDates('2026-12-30', 3, 7)).toEqual(['2026-12-30', '2027-01-06', '2027-01-13'])
  })
  it('is stable across DST', () => {
    expect(spreadDates('2026-03-07', 2, 1)).toEqual(['2026-03-07', '2026-03-08'])
    expect(spreadDates('2026-03-07', 3, 1)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09'])
  })
})

describe('spreadDates validation', () => {
  it('throws a clear error on an invalid start', () => {
    expect(() => spreadDates('2026-02-30', 2, 1)).toThrow('spreadDates: invalid start date')
    expect(() => spreadDates('junk', 2, 1)).toThrow('spreadDates: invalid start date')
  })
})

describe('templateSupportsScheduling', () => {
  it('gates on the minimum template version', () => {
    expect(SCHEDULING_MIN_TEMPLATE).toBe('2026.09.17')
    expect(templateSupportsScheduling('2026.09.17')).toBe(true)
    expect(templateSupportsScheduling('2026.09.20')).toBe(true)
    expect(templateSupportsScheduling('2026.09.16')).toBe(false)
    expect(templateSupportsScheduling(null)).toBe(false)
  })
})
