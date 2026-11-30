// Search Console: find the client's property and read Search Analytics.
import { GSC_SCOPE, googleJson } from './google-auth'
import { apex } from './domains'

const API = 'https://www.googleapis.com/webmasters/v3'

export interface GscSite {
  siteUrl: string
  permissionLevel: string
}

export async function listGscSites(): Promise<GscSite[]> {
  const r = await googleJson<{ siteEntry?: GscSite[] }>(GSC_SCOPE, `${API}/sites`)
  return r.siteEntry ?? []
}

function propertyApex(siteUrl: string): string | null {
  if (siteUrl.startsWith('sc-domain:')) return apex(siteUrl.slice('sc-domain:'.length).toLowerCase())
  try {
    return apex(new URL(siteUrl).hostname.toLowerCase())
  } catch {
    return null
  }
}

function rank(siteUrl: string): number {
  if (siteUrl.startsWith('sc-domain:')) return 0
  if (siteUrl.startsWith('https://')) return 1
  return 2
}

/**
 * The best property for the client: a domain property first (covers every
 * host and protocol), then https, then http. Unverified entries don't count.
 * `preferred` (the operator's own setting) wins only when it is one of THIS
 * client's domains: the one service account can read every client's
 * properties, so an unchecked id would let one client's page pull another's data.
 */
export function matchGscProperty(sites: GscSite[], apexes: string[], preferred?: string): string | null {
  const usable = sites.filter((s) => s.permissionLevel !== 'siteUnverifiedUser')
  if (preferred && apexes.includes(propertyApex(preferred) ?? '') && usable.some((s) => s.siteUrl === preferred)) {
    return preferred
  }
  for (const a of apexes) {
    const hits = usable.filter((s) => propertyApex(s.siteUrl) === a).sort((x, y) => rank(x.siteUrl) - rank(y.siteUrl))
    if (hits.length > 0) return hits[0].siteUrl
  }
  return null
}

export interface GscQueryRequest {
  startDate: string
  endDate: string
  dimensions: Array<'date' | 'page' | 'query' | 'device' | 'country'>
  rowLimit?: number
  dimensionFilterGroups?: Array<{
    filters: Array<{ dimension: string; operator: string; expression: string }>
  }>
}

export interface GscRow {
  keys?: string[]
  clicks: number
  impressions: number
  ctr: number
  position: number
}

export type GscQueryFn = (req: GscQueryRequest & { startRow?: number }) => Promise<GscRow[]>

export function gscQueryFn(property: string): GscQueryFn {
  return async (req) => {
    const r = await googleJson<{ rows?: GscRow[] }>(
      GSC_SCOPE,
      `${API}/sites/${encodeURIComponent(property)}/searchAnalytics/query`,
      { ...req, dataState: 'final' }
    )
    return r.rows ?? []
  }
}

/** Page through results (the API caps a call at 25,000 rows). */
export async function queryAll(q: GscQueryFn, req: GscQueryRequest, maxRows: number): Promise<GscRow[]> {
  const pageSize = Math.min(25_000, maxRows)
  const out: GscRow[] = []
  for (let startRow = 0; out.length < maxRows; startRow += pageSize) {
    const rows = await q({ ...req, rowLimit: pageSize, startRow })
    out.push(...rows)
    if (rows.length < pageSize) break
  }
  return out.slice(0, maxRows)
}
