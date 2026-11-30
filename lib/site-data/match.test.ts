import { afterEach, describe, expect, it, vi } from 'vitest'
import { clientApexes, matchableApexes } from './domains'
import { matchGscProperty, queryAll, type GscRow } from './gsc'
import { matchGa4Property } from './ga4'
import { bingCall, matchBingSite, parseBingDate } from './bing'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('clientApexes', () => {
  it('collects apex hosts, skipping staging', () => {
    expect(clientApexes(['https://bbl-x.vercel.app', 'www.bblcpa.com', 'https://bblcpa.com/about', null])).toEqual(['bblcpa.com'])
  })
})

describe('matchableApexes', () => {
  it('matches only on the admin-controlled website_url domain', () => {
    expect(matchableApexes('https://www.firm.com')).toEqual(['firm.com'])
    expect(matchableApexes(null)).toEqual([])
  })
})

describe('matchGscProperty', () => {
  const sites = [
    { siteUrl: 'http://www.firm.com/', permissionLevel: 'siteRestrictedUser' },
    { siteUrl: 'https://www.firm.com/', permissionLevel: 'siteRestrictedUser' },
    { siteUrl: 'sc-domain:firm.com', permissionLevel: 'siteRestrictedUser' },
    { siteUrl: 'sc-domain:other.com', permissionLevel: 'siteUnverifiedUser' },
  ]
  it('prefers the domain property, then https', () => {
    expect(matchGscProperty(sites, ['firm.com'])).toBe('sc-domain:firm.com')
    expect(matchGscProperty(sites.slice(0, 2), ['firm.com'])).toBe('https://www.firm.com/')
  })
  it('honours a readable preferred property and ignores unverified ones', () => {
    expect(matchGscProperty(sites, ['firm.com'], 'http://www.firm.com/')).toBe('http://www.firm.com/')
    expect(matchGscProperty(sites, ['other.com'])).toBeNull()
  })

  it("never honours another client's property typed into this client's settings", () => {
    const shared = [...sites, { siteUrl: 'sc-domain:rival.com', permissionLevel: 'siteRestrictedUser' }]
    expect(matchGscProperty(shared, ['firm.com'], 'sc-domain:rival.com')).toBe('sc-domain:firm.com')
    expect(matchGscProperty(shared, ['nope.com'], 'sc-domain:rival.com')).toBeNull()
  })
})

describe('queryAll', () => {
  it('pages until a short page and respects the cap', async () => {
    const row: GscRow = { keys: ['x'], clicks: 1, impressions: 1, ctr: 1, position: 1 }
    const q = vi.fn(async (req: { startRow?: number; rowLimit?: number }) =>
      Array.from({ length: req.startRow === 0 ? req.rowLimit! : 10 }, () => row)
    )
    const rows = await queryAll(q, { startDate: 'a', endDate: 'b', dimensions: ['page', 'query'] }, 50_000)
    expect(rows).toHaveLength(25_010)
    expect(q).toHaveBeenCalledTimes(2)
    expect((await queryAll(q, { startDate: 'a', endDate: 'b', dimensions: ['date'] }, 1000)).length).toBe(1000)
  })
})

describe('matchGa4Property', () => {
  const props = [
    { propertyId: '111', displayName: 'Old', streamHosts: ['www.firm.com'] },
    { propertyId: '222', displayName: 'Other', streamHosts: ['other.com'] },
  ]
  it('matches by web stream host; a preferred id must be on this client\'s domain', () => {
    const both = [...props, { propertyId: '333', displayName: 'New site', streamHosts: ['firm.com'] }]
    expect(matchGa4Property(props, ['firm.com'])).toBe('111')
    expect(matchGa4Property(both, ['firm.com'], '333')).toBe('333')
    expect(matchGa4Property(props, ['firm.com'], '222')).toBe('111')
    expect(matchGa4Property(props, ['nope.com'], '222')).toBeNull()
    expect(matchGa4Property(props, ['nope.com'], '999')).toBeNull()
  })
})

describe('bing', () => {
  it('matches a verified site first', () => {
    const sites = [
      { Url: 'http://firm.com/', IsVerified: false },
      { Url: 'https://www.firm.com/', IsVerified: true },
    ]
    expect(matchBingSite(sites, ['firm.com'])?.Url).toBe('https://www.firm.com/')
    expect(matchBingSite(sites, ['x.com'])).toBeNull()
  })

  it('parses WCF dates', () => {
    expect(parseBingDate('/Date(1764460800000)/')).toBe('2025-11-30')
    expect(parseBingDate('/Date(1764460800000-0800)/')).toBe('2025-11-30')
    expect(parseBingDate('nope')).toBeNull()
  })

  it('never puts the API key in an error', async () => {
    vi.stubEnv('BING_WEBMASTER_API_KEY', 'super-secret-key')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      throw new Error(`connect failed for ${url}`)
    }))
    const e1 = await bingCall('GetUserSites').catch((e: Error) => e)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })))
    const e2 = await bingCall('GetQueryStats', { siteUrl: 'https://firm.com/' }).catch((e: Error) => e)
    for (const e of [e1, e2]) {
      expect(String((e as Error).message)).not.toMatch(/super-secret-key/)
      expect(JSON.stringify(e)).not.toMatch(/super-secret-key/)
    }
    expect((e2 as Error).message).toBe('Bing GetQueryStats failed (500)')
  })
})
