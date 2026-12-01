// GA4: find the client's property (Admin API) and run reports (Data API).
import { GA_SCOPE, googleJson } from './google-auth'
import { apex, hostOf } from './domains'

const ADMIN = 'https://analyticsadmin.googleapis.com/v1beta'
const DATA = 'https://analyticsdata.googleapis.com/v1beta'

export interface Ga4Property {
  propertyId: string
  displayName: string
  streamHosts: string[]
}

interface AccountSummaries {
  accountSummaries?: Array<{ propertySummaries?: Array<{ property: string; displayName?: string }> }>
  nextPageToken?: string
}
interface DataStreams {
  dataStreams?: Array<{ type?: string; webStreamData?: { defaultUri?: string } }>
}

export async function listGa4Properties(): Promise<Ga4Property[]> {
  const props: Array<{ property: string; displayName?: string }> = []
  let pageToken: string | undefined
  do {
    const r = await googleJson<AccountSummaries>(
      GA_SCOPE,
      `${ADMIN}/accountSummaries?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
    )
    for (const a of r.accountSummaries ?? []) props.push(...(a.propertySummaries ?? []))
    pageToken = r.nextPageToken
  } while (pageToken)

  const out: Ga4Property[] = []
  for (const p of props) {
    const id = p.property.replace(/^properties\//, '')
    let streamHosts: string[] = []
    try {
      const s = await googleJson<DataStreams>(GA_SCOPE, `${ADMIN}/properties/${id}/dataStreams`)
      streamHosts = (s.dataStreams ?? [])
        .map((d) => hostOf(d.webStreamData?.defaultUri))
        .filter((h): h is string => !!h)
    } catch {
      // A property we can list but not inspect: matchable by explicit id only.
    }
    out.push({ propertyId: id, displayName: p.displayName ?? id, streamHosts })
  }
  return out
}

/**
 * `preferred` (Measurement setup's GA4 property id) wins only when its web
 * stream is on one of THIS client's domains (cross-client guard, see gsc.ts).
 */
export function matchGa4Property(props: Ga4Property[], apexes: string[], preferred?: string): string | null {
  const own = (p: Ga4Property) => p.streamHosts.some((h) => apexes.includes(apex(h)))
  const pref = preferred ? props.find((p) => p.propertyId === preferred) : undefined
  if (pref && own(pref)) return pref.propertyId
  for (const a of apexes) {
    const hit = props.find((p) => p.streamHosts.some((h) => apex(h) === a))
    if (hit) return hit.propertyId
  }
  return null
}

/** When the property was created: months before it hold no data (not zero traffic). */
export async function ga4PropertyCreateTime(propertyId: string): Promise<string | null> {
  const r = await googleJson<{ createTime?: string }>(GA_SCOPE, `${ADMIN}/properties/${propertyId}`)
  return r.createTime ?? null
}

export interface Ga4ReportRequest {
  dateRanges: Array<{ startDate: string; endDate: string }>
  dimensions: Array<{ name: string }>
  metrics: Array<{ name: string }>
  dimensionFilter?: unknown
  orderBys?: unknown[]
  limit?: number
}

export interface Ga4Row {
  dimensionValues?: Array<{ value?: string }>
  metricValues?: Array<{ value?: string }>
}

export type Ga4ReportFn = (req: Ga4ReportRequest) => Promise<Ga4Row[]>

export function ga4ReportFn(propertyId: string): Ga4ReportFn {
  return async (req) => {
    const r = await googleJson<{ rows?: Ga4Row[] }>(GA_SCOPE, `${DATA}/properties/${propertyId}:runReport`, req)
    return r.rows ?? []
  }
}

export function dim(row: Ga4Row, i: number): string {
  return row.dimensionValues?.[i]?.value ?? ''
}

export function met(row: Ga4Row, i: number): number {
  const n = Number(row.metricValues?.[i]?.value ?? 0)
  return Number.isFinite(n) ? n : 0
}
