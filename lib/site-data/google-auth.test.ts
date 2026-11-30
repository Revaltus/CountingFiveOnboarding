import { createVerify, generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GSC_SCOPE, SiteDataConfigError, __resetTokenCacheForTests, buildAssertion, getAccessToken, googleJson } from './google-auth'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

beforeEach(() => {
  __resetTokenCacheForTests()
  vi.stubEnv('GOOGLE_SA_EMAIL', 'data@proj.iam.gserviceaccount.com')
  vi.stubEnv('GOOGLE_SA_PRIVATE_KEY', PEM.replace(/\n/g, '\\n'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('buildAssertion', () => {
  it('signs an RS256 JWT for the token endpoint', () => {
    const jwt = buildAssertion('sa@x.com', PEM, GSC_SCOPE, 1000)
    const [h, c, sig] = jwt.split('.')
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toEqual({
      iss: 'sa@x.com',
      scope: GSC_SCOPE,
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1000,
      exp: 4600,
    })
    const v = createVerify('RSA-SHA256')
    v.update(`${h}.${c}`)
    expect(v.verify(publicKey, Buffer.from(sig, 'base64url'))).toBe(true)
  })
})

describe('getAccessToken', () => {
  it('exchanges once and caches per scope (escaped PEM accepted)', async () => {
    const fetchMock = vi.fn(async () => Response.json({ access_token: 'tok', expires_in: 3600 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await getAccessToken(GSC_SCOPE)).toBe('tok')
    expect(await getAccessToken(GSC_SCOPE)).toBe('tok')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('fails with a config error when the service account is missing', async () => {
    vi.stubEnv('GOOGLE_SA_EMAIL', '')
    await expect(getAccessToken(GSC_SCOPE)).rejects.toBeInstanceOf(SiteDataConfigError)
  })

  it('surfaces the API status and message, not the token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('oauth2') ? Response.json({ access_token: 'secret-token' }) : Response.json({ error: { message: 'User does not have sufficient permission' } }, { status: 403 })
      )
    )
    const err = await googleJson(GSC_SCOPE, 'https://www.googleapis.com/webmasters/v3/sites').catch((e: Error & { status?: number }) => e)
    expect(err).toMatchObject({ status: 403 })
    expect((err as Error).message).toMatch(/403: User does not have/)
    expect((err as Error).message).not.toMatch(/secret-token/)
  })
})
