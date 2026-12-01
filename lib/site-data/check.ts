// "Check access": can the Revaltus service account read this client's Search
// Console + GA4 property, and is the site in the Revaltus Bing account?
// Discovery only — no data pulls. Fills empty Measurement-setup fields.
import { createServerClient } from '@/lib/supabase/server'
import { fillEmptyMeasurementFields, loadMeasurement } from '@/lib/content/measurement-settings'
import type { SessionSchema } from '@/types/session-schema'
import { GoogleApiError, SiteDataConfigError, serviceAccountEmail } from './google-auth'
import { listGscSites, matchGscProperty } from './gsc'
import { listGa4Properties, matchGa4Property } from './ga4'
import { BingApiError, bingCall, matchBingSite, type BingCallFn, type BingSite } from './bing'
import { matchableApexes } from './domains'
import { ensureConnection, updateConnection } from './store'
import type { ConnectionStatus } from './types'

export interface SessionSiteInfo {
  apexes: string[]
  firmName: string | null
}

export async function loadSessionSiteInfo(sessionId: string): Promise<SessionSiteInfo> {
  const { data, error } = await createServerClient()
    .from('sessions')
    .select('website_url, schema_data')
    .eq('id', sessionId)
    .single()
  if (error || !data) throw new Error(error?.message ?? 'session not found')
  const firmName = (data.schema_data as SessionSchema | null)?.business?.name?.trim() || null
  return { apexes: matchableApexes(data.website_url), firmName }
}

export interface SourceResult {
  status: ConnectionStatus
  detail: string
  matched: string | null
}

function failure(err: unknown, what: string): SourceResult {
  if (err instanceof SiteDataConfigError) return { status: 'error', detail: err.message, matched: null }
  if (err instanceof GoogleApiError && (err.status === 401 || err.status === 403)) {
    return { status: 'no_access', detail: `${what}: access denied (${err.status})`, matched: null }
  }
  if (err instanceof GoogleApiError) {
    // Google's own error text can name other properties/accounts; keep it in the logs.
    console.warn(`[site-data] ${what} check:`, err.message)
    return { status: 'error', detail: `${what}: Google API error (${err.status})`, matched: null }
  }
  if (err instanceof BingApiError) return { status: 'error', detail: err.message, matched: null }
  return { status: 'error', detail: `${what} check failed`, matched: null }
}

export async function checkGsc(apexes: string[], preferred?: string): Promise<SourceResult> {
  try {
    const match = matchGscProperty(await listGscSites(), apexes, preferred)
    if (match) return { status: 'ok', detail: `Reading ${match}`, matched: match }
    return {
      status: 'no_access',
      detail: `No Search Console property for ${apexes.join(', ') || 'this site'} is shared with ${serviceAccountEmail()}. Add it as a Restricted user.`,
      matched: null,
    }
  } catch (err) {
    return failure(err, 'Search Console')
  }
}

export async function checkGa4(apexes: string[], preferred?: string): Promise<SourceResult> {
  try {
    const match = matchGa4Property(await listGa4Properties(), apexes, preferred)
    if (match) return { status: 'ok', detail: `Reading GA4 property ${match}`, matched: match }
    return {
      status: 'no_access',
      detail: `No GA4 property for ${apexes.join(', ') || 'this site'} is shared with ${serviceAccountEmail()}. Add it as a Viewer (or set the property ID in Measurement setup).`,
      matched: null,
    }
  } catch (err) {
    return failure(err, 'Google Analytics')
  }
}

export async function checkBing(apexes: string[], call: BingCallFn = bingCall): Promise<SourceResult> {
  try {
    const site = matchBingSite((await call<BingSite[]>('GetUserSites')) ?? [], apexes)
    if (!site) {
      return {
        status: 'not_found',
        detail: `${apexes[0] ?? 'This site'} is not in the Revaltus Bing Webmaster account yet. Add it there.`,
        matched: null,
      }
    }
    if (!site.IsVerified) {
      return {
        status: 'no_access',
        detail: `${site.Url} is added but not verified. Put the Bing code in Measurement setup, publish, then verify in Bing.`,
        matched: site.Url,
      }
    }
    return { status: 'ok', detail: `Reading ${site.Url}`, matched: site.Url }
  } catch (err) {
    return failure(err, 'Bing')
  }
}

export async function runAccessCheck(sessionId: string): Promise<void> {
  await ensureConnection(sessionId)
  const [{ apexes }, measurement] = await Promise.all([loadSessionSiteInfo(sessionId), loadMeasurement(sessionId)])
  const [gsc, ga4, bing] = await Promise.all([
    checkGsc(apexes, measurement.settings.gscProperty),
    checkGa4(apexes, measurement.settings.ga4PropertyId),
    checkBing(apexes),
  ])
  await updateConnection(sessionId, {
    gsc_status: gsc.status,
    gsc_detail: gsc.detail,
    gsc_property: gsc.status === 'ok' ? gsc.matched : null,
    ga4_status: ga4.status,
    ga4_detail: ga4.detail,
    ga4_property_id: ga4.status === 'ok' ? ga4.matched : null,
    bing_status: bing.status,
    bing_detail: bing.detail,
    bing_site_url: bing.status === 'ok' ? bing.matched : null,
    last_checked_at: new Date().toISOString(),
  })
  await fillEmptyMeasurementFields(sessionId, {
    ...(gsc.status === 'ok' && gsc.matched ? { gscProperty: gsc.matched } : {}),
    ...(ga4.status === 'ok' && ga4.matched ? { ga4PropertyId: ga4.matched } : {}),
  })
}
