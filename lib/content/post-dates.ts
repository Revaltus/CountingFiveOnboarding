import { compareTemplateVersions } from '@/lib/content/block-catalog'

/** Timezone that defines "today" for post dates (same constant in the client template). */
export const SITE_TZ = 'America/New_York'

/** First template release that hides scheduled (future-dated) posts. */
export const SCHEDULING_MIN_TEMPLATE = '2026.09.17'

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Today's calendar day (YYYY-MM-DD) in the site timezone. */
export function todayInSiteTz(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SITE_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Strict YYYY-MM-DD that is also a real calendar day (2026-02-30 is false). */
export function isValidPostDate(s: string): boolean {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

/** True when the date is valid and after today. Invalid or empty means live. */
export function isScheduled(date: string, today: string = todayInSiteTz()): boolean {
  return isValidPostDate(date) && date > today
}

/** `count` dates starting at `start`, `everyNDays` apart. UTC-noon math, so DST never shifts a day. */
export function spreadDates(start: string, count: number, everyNDays: number): string[] {
  if (!isValidPostDate(start)) throw new Error('spreadDates: invalid start date')
  const [y, m, d] = start.split('-').map(Number)
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    out.push(new Date(Date.UTC(y, m - 1, d + i * everyNDays, 12)).toISOString().slice(0, 10))
  }
  return out
}

export function templateSupportsScheduling(version: string | null): boolean {
  return !!version && compareTemplateVersions(version, SCHEDULING_MIN_TEMPLATE) >= 0
}
