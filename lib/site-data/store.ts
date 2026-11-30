// site_data_connections + site_analytics_snapshots I/O (mig 089). Service-role:
// callers MUST gate with requireOnboardingSessionAccess first.
import { createServerClient } from '@/lib/supabase/server'
import { asJson } from '@/lib/supabase/json-typed'
import type { Database } from '@/types/database'
import type { BaselineStatus, ConnectionStatus, SiteDataSource, SourceSnapshot } from './types'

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
