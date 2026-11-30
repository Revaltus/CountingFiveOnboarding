import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkBing } from './check'
import type { BingCallFn } from './bing'

afterEach(() => vi.unstubAllEnvs())

const call = (sites: unknown): BingCallFn => (async () => sites) as unknown as BingCallFn

describe('checkBing', () => {
  it('distinguishes ok / unverified / not added', async () => {
    expect(await checkBing(['firm.com'], call([{ Url: 'https://firm.com/', IsVerified: true }]))).toMatchObject({
      status: 'ok',
      matched: 'https://firm.com/',
    })
    expect((await checkBing(['firm.com'], call([{ Url: 'https://firm.com/', IsVerified: false }]))).status).toBe('no_access')
    expect((await checkBing(['firm.com'], call([]))).status).toBe('not_found')
  })

  it('reports a missing API key as an error without throwing', async () => {
    vi.stubEnv('BING_WEBMASTER_API_KEY', '')
    const r = await checkBing(['firm.com'])
    expect(r.status).toBe('error')
    expect(r.detail).toMatch(/BING_WEBMASTER_API_KEY/)
  })
})
