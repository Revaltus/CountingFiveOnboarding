import { isValidPostDate, spreadDates } from '@/lib/content/post-dates'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Dec 15" for the current year, "Jan 5, 2027" otherwise. Caller guarantees a valid day. */
export function formatShortDate(day: string, today: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const base = `${MONTHS[m - 1]} ${d}`
  return String(y) === today.slice(0, 4) ? base : `${base}, ${y}`
}

/** Badge text for a scheduled post, e.g. "Scheduled · Dec 15". */
export function scheduledBadgeLabel(date: string, today: string): string {
  return `Scheduled · ${formatShortDate(date, today)}`
}

/** Oldest current date first, then path; posts with no date last. Does not mutate the input. */
export function sortForSpread<T extends { path: string; date: string }>(posts: readonly T[]): T[] {
  return [...posts].sort((a, b) => {
    if (a.date !== b.date) {
      if (!a.date) return 1
      if (!b.date) return -1
      return a.date < b.date ? -1 : 1
    }
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })
}

export type DatesMode = 'set' | 'spread'
export type SpreadUnit = 'days' | 'weeks'

/** Days between spread posts: N days, or 7 x N for weeks. Null when N is not a whole number >= 1. */
export function everyNDaysFor(n: number, unit: SpreadUnit): number | null {
  if (!Number.isInteger(n) || n < 1) return null
  return unit === 'weeks' ? n * 7 : n
}

export interface DatesFormState {
  mode: DatesMode
  start: string
  every: number
  unit: SpreadUnit
}

/**
 * New date per selected post, in list order. Empty when the start date or step is invalid
 * (no preview yet), so the caller never hits spreadDates' throw.
 */
export function previewDates(form: DatesFormState, count: number): string[] {
  if (count === 0 || !isValidPostDate(form.start)) return []
  if (form.mode === 'set') return Array<string>(count).fill(form.start)
  const step = everyNDaysFor(form.every, form.unit)
  return step === null ? [] : spreadDates(form.start, count, step)
}

/** True when any preview date falls after today and the template can't hide scheduled posts. */
export function blocksFutureDates(
  dates: string[],
  today: string,
  templateSupportsScheduling: boolean
): boolean {
  return !templateSupportsScheduling && dates.some((d) => d > today)
}

/** Selected paths that have unsaved edits in the editor and so must not be submitted. */
export function blockedPaths(selected: Iterable<string>, dirty: ReadonlySet<string>): string[] {
  return [...selected].filter((p) => dirty.has(p))
}

/** Parse the raw "every N" text; NaN (rejected by everyNDaysFor) when empty or not a number. */
export function parseEvery(raw: string): number {
  return raw.trim() === '' ? NaN : Number(raw)
}

/** Updated paths whose cached copy should be reloaded: cached and not dirty. */
export function pathsToReload(
  updated: string[],
  cached: ReadonlySet<string>,
  dirty: ReadonlySet<string>
): string[] {
  return updated.filter((p) => cached.has(p) && !dirty.has(p))
}
