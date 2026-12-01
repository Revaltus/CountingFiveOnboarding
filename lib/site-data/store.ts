// site_data_connections + site_analytics_snapshots I/O (mig 089). Service-role:
// callers MUST gate with requireOnboardingSessionAccess first.
import { createServerClient } from '@/lib/supabase/server'
import { asJson } from '@/lib/supabase/json-typed'
import type { Database } from '@/types/database'
import type { BaselineStatus, ConnectionStatus, MonthlyData, MonthlyRow, SiteDataSource, SourceSnapshot } from './types'

export type ConnectionRow = Database['public']['Tables']['site_data_connections']['Row']
type ConnectionUpdate = Database['public']['Tables']['site_data_connections']['Update']

export const MAX_BASELINE_ATTEMPTS = 3

export async function getConnection(sessionId: string): Promise<ConnectionRow | null> {
  const { data, error } = await createServerClient()
    .from('site_data_connections')
    .select('*')
    .eq('session_id', sessionId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

export async function ensureConnection(sessionId: string): Promise<ConnectionRow> {
  const existing = await getConnection(sessionId)
  if (existing) return existing
  const { error } = await createServerClient()
    .from('site_data_connections')
    .upsert({ session_id: sessionId }, { onConflict: 'session_id', ignoreDuplicates: true })
  if (error) throw new Error(error.message)
  const row = await getConnection(sessionId)
  if (!row) throw new Error('site_data_connections row missing after insert')
  return row
}

export async function updateConnection(sessionId: string, patch: ConnectionUpdate): Promise<void> {
  const { error } = await createServerClient()
    .from('site_data_connections')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('session_id', sessionId)
  if (error) throw new Error(error.message)
}

export type ClaimResult = { claimed: true; row: ConnectionRow } | { claimed: false; reason: 'busy' | 'attempts' }

/**
 * Atomic claim (compare-and-set on status + attempts, like the Visibility run
 * route): only one caller moves none|error → running.
 */
export async function claimBaseline(sessionId: string): Promise<ClaimResult> {
  const row = await ensureConnection(sessionId)
  if (row.baseline_attempts >= MAX_BASELINE_ATTEMPTS && row.baseline_status === 'error') {
    return { claimed: false, reason: 'attempts' }
  }
  const now = new Date().toISOString()
  const { data, error } = await createServerClient()
    .from('site_data_connections')
    .update({
      baseline_status: 'running' satisfies BaselineStatus,
      baseline_detail: 'Starting…',
      baseline_attempts: row.baseline_attempts + 1,
      baseline_started_at: now,
      updated_at: now,
    })
    .eq('session_id', sessionId)
    .eq('baseline_attempts', row.baseline_attempts)
    .in('baseline_status', ['none', 'error', 'done'])
    .select('*')
  if (error) throw new Error(error.message)
  if (!data?.length) return { claimed: false, reason: 'busy' }
  return { claimed: true, row: data[0] }
}

export async function baselineSources(sessionId: string): Promise<SiteDataSource[]> {
  const { data, error } = await createServerClient()
    .from('site_analytics_snapshots')
    .select('source')
    .eq('session_id', sessionId)
    .eq('kind', 'baseline')
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => r.source as SiteDataSource)
}

/** Insert an immutable baseline. Returns false when one already exists. */
export async function insertBaseline(sessionId: string, source: SiteDataSource, snap: SourceSnapshot<unknown>): Promise<boolean> {
  const { error } = await createServerClient()
    .from('site_analytics_snapshots')
    .insert({
      session_id: sessionId,
      source,
      kind: 'baseline',
      period_start: snap.window.start,
      period_end: snap.window.end,
      data: asJson(snap.data),
      unavailable: asJson(snap.unavailable),
    })
  if (!error) return true
  if (error.code === '23505') return false
  throw new Error(error.message)
}

export async function loadBaselines(
  sessionId: string
): Promise<Array<{ source: SiteDataSource; data: unknown; unavailable: unknown; created_at: string; period_start: string; period_end: string }>> {
  const { data, error } = await createServerClient()
    .from('site_analytics_snapshots')
    .select('source, data, unavailable, created_at, period_start, period_end')
    .eq('session_id', sessionId)
    .eq('kind', 'baseline')
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => ({ ...r, source: r.source as SiteDataSource }))
}

export function statusOf(row: ConnectionRow | null, source: SiteDataSource): ConnectionStatus {
  if (!row) return 'unchecked'
  return (source === 'gsc' ? row.gsc_status : source === 'ga4' ? row.ga4_status : row.bing_status) as ConnectionStatus
}

// ---------------------------------------------------------------- monthly (mig 090)

/** A capture holding the claim longer than this is presumed dead. */
export const MONTHLY_CLAIM_TTL_MS = 15 * 60_000

/** CAS lock: one monthly-capture worker per session. */
export async function claimMonthly(sessionId: string, now = new Date()): Promise<boolean> {
  await ensureConnection(sessionId)
  const stale = new Date(now.getTime() - MONTHLY_CLAIM_TTL_MS).toISOString()
  const { data, error } = await createServerClient()
    .from('site_data_connections')
    .update({ monthly_claimed_at: now.toISOString() })
    .eq('session_id', sessionId)
    .or(`monthly_claimed_at.is.null,monthly_claimed_at.lt.${stale}`)
    .select('session_id')
  if (error) throw new Error(error.message)
  return (data?.length ?? 0) > 0
}

export async function releaseMonthly(sessionId: string): Promise<void> {
  const { error } = await createServerClient()
    .from('site_data_connections')
    .update({ monthly_claimed_at: null })
    .eq('session_id', sessionId)
  if (error) throw new Error(error.message)
}

/** `${source}:${YYYY-MM}` for every stored month. */
export async function monthlyKeys(sessionId: string): Promise<Set<string>> {
  const { data, error } = await createServerClient()
    .from('site_analytics_snapshots')
    .select('source, period_start')
    .eq('session_id', sessionId)
    .eq('kind', 'monthly')
  if (error) throw new Error(error.message)
  return new Set((data ?? []).map((r) => `${r.source}:${r.period_start.slice(0, 7)}`))
}

/** Insert one month. Returns false when it already exists (idempotent). */
export async function insertMonthly(
  sessionId: string,
  source: SiteDataSource,
  span: { start: string; end: string },
  snap: { data: unknown; unavailable: unknown }
): Promise<boolean> {
  const { error } = await createServerClient()
    .from('site_analytics_snapshots')
    .insert({
      session_id: sessionId,
      source,
      kind: 'monthly',
      period_start: span.start,
      period_end: span.end,
      data: asJson(snap.data),
      unavailable: asJson(snap.unavailable),
    })
  if (!error) return true
  if (error.code === '23505') return false
  throw new Error(error.message)
}

export async function loadMonthly(sessionId: string): Promise<MonthlyRow[]> {
  const { data, error } = await createServerClient()
    .from('site_analytics_snapshots')
    .select('source, period_start, data, unavailable')
    .eq('session_id', sessionId)
    .eq('kind', 'monthly')
    .order('period_start', { ascending: true })
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => ({
    source: r.source as SiteDataSource,
    month: r.period_start.slice(0, 7),
    data: r.data as unknown as MonthlyData,
    unavailable: (Array.isArray(r.unavailable) ? r.unavailable : []) as unknown as MonthlyRow['unavailable'],
  }))
}

export interface MonthlyCoverage {
  count: number
  first: string | null
  last: string | null
}

/** Months stored per source (for the Measurement page). */
export function coverageOf(keys: ReadonlySet<string>): Record<SiteDataSource, MonthlyCoverage> {
  const out: Record<SiteDataSource, MonthlyCoverage> = {
    gsc: { count: 0, first: null, last: null },
    ga4: { count: 0, first: null, last: null },
    bing: { count: 0, first: null, last: null },
  }
  for (const key of keys) {
    const [source, month] = key.split(':') as [SiteDataSource, string]
    const c = out[source]
    if (!c) continue
    c.count++
    if (!c.first || month < c.first) c.first = month
    if (!c.last || month > c.last) c.last = month
  }
  return out
}
