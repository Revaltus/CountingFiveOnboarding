// Bing Webmaster Tools JSON API, one Revaltus account / API key for every
// client site. The key travels in the query string, so errors are rebuilt
// WITHOUT the URL and nothing here ever logs a request URL.
import { apex, hostOf } from './domains'
import { SiteDataConfigError } from './google-auth'

const API = 'https://ssl.bing.com/webmaster/api.svc/json'

export class BingApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number
  ) {
    super(`Bing ${method} failed (${status || 'network error'})`)
  }
}

export type BingCallFn = <T>(method: string, params?: Record<string, string>) => Promise<T>

export const bingCall: BingCallFn = async <T,>(method: string, params: Record<string, string> = {}) => {
  const key = process.env.BING_WEBMASTER_API_KEY?.trim()
  if (!key) throw new SiteDataConfigError('Bing Webmaster API key is not configured (BING_WEBMASTER_API_KEY)')
  const qs = new URLSearchParams({ ...params, apikey: key })
  let res: Response
  try {
    res = await fetch(`${API}/${method}?${qs}`, { signal: AbortSignal.timeout(30_000) })
  } catch {
    throw new BingApiError(method, 0)
  }
  if (!res.ok) throw new BingApiError(method, res.status)
  const body = (await res.json()) as { d?: T }
  return body.d as T
}

export interface BingSite {
  Url: string
  IsVerified: boolean
}

export function matchBingSite(sites: BingSite[], apexes: string[]): BingSite | null {
  for (const a of apexes) {
    const hits = sites.filter((s) => {
      const h = hostOf(s.Url)
      return h !== null && apex(h) === a
    })
    if (hits.length > 0) return hits.find((s) => s.IsVerified) ?? hits[0]
  }
  return null
}

/** Bing's WCF dates: "/Date(1700000000000)/" or "/Date(1700000000000-0700)/". */
export function parseBingDate(v: unknown): string | null {
  const m = typeof v === 'string' ? /\/Date\((-?\d+)(?:[+-]\d{4})?\)\//.exec(v) : null
  if (!m) return null
  const d = new Date(Number(m[1]))
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}
