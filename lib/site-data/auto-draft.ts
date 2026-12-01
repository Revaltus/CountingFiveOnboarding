// Monthly auto-draft: once last month's data is captured for every connected
// Google source, queue that month's Visibility Report (with Results) for a
// launched client. The operator still reviews, edits and publishes.
import { MAX_REPORT_RUN_ATTEMPTS } from '@/lib/visibility/types'
import type { SiteDataSource } from './types'

export const AUTO_DRAFT_FROM_DAY = 5

export interface DraftCandidate {
  sessionId: string
  launchDate: string | null
  connected: SiteDataSource[]
  liveSiteUrl: string | null
}

/** Pure: should this client (with no report for `month` yet) get an auto-drafted one? */
export function draftDecision(
  c: DraftCandidate,
  month: string,
  have: ReadonlySet<string>
): { draft: true } | { draft: false; reason: string } {
  if (!c.launchDate) return { draft: false, reason: 'no launch date' }
  if (c.launchDate.slice(0, 7) > month) return { draft: false, reason: 'not launched in that month' }
  if (!c.liveSiteUrl) return { draft: false, reason: 'no live site URL' }
  const google = c.connected.filter((s) => s === 'gsc' || s === 'ga4')
  if (!google.length) return { draft: false, reason: 'no Google source connected' }
  if (!google.every((s) => have.has(`${s}:${month}`))) return { draft: false, reason: 'month not captured yet' }
  return { draft: true }
}

/** A queued report the cron created but whose run never started (trigger failed). */
export const STALE_QUEUED_MS = 10 * 60_000

export interface ExistingReport {
  id: string
  status: string
  attempts: number
  created_at: string
}

/**
 * For a month that already has a report: re-trigger its run when the run never
 * started (queued for a while) or failed with attempts left; otherwise leave it.
 */
export function rescueRun(r: ExistingReport, now: Date): boolean {
  if (r.status === 'queued') return now.getTime() - Date.parse(r.created_at) > STALE_QUEUED_MS
  if (r.status === 'error') return r.attempts < MAX_REPORT_RUN_ATTEMPTS
  return false
}
