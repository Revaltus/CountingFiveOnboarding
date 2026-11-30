// Service-account auth for Google APIs: sign a JWT (RS256) with node:crypto and
// exchange it for an access token. No client OAuth — each client adds
// GOOGLE_SA_EMAIL as a Search Console user and a GA4 Viewer. Server-only.
import { createSign } from 'node:crypto'

export const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'
export const GA_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'

export class SiteDataConfigError extends Error {}

export function serviceAccountEmail(): string | null {
  return process.env.GOOGLE_SA_EMAIL?.trim() || null
}

function credentials(): { email: string; key: string } {
  const email = serviceAccountEmail()
  // Vercel/.env store the PEM with literal "\n" escapes.
  const key = process.env.GOOGLE_SA_PRIVATE_KEY?.replace(/\\n/g, '\n').trim()
  if (!email || !key) throw new SiteDataConfigError('Google service account is not configured (GOOGLE_SA_EMAIL / GOOGLE_SA_PRIVATE_KEY)')
  return { email, key }
}

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url')

/** Exported for tests: the signed assertion for one scope. */
export function buildAssertion(email: string, privateKey: string, scope: string, nowSec: number): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify({ iss: email, scope, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }))
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claims}`)
  return `${header}.${claims}.${b64url(signer.sign(privateKey))}`
}

const cache = new Map<string, { token: string; expiresAt: number }>()

export function __resetTokenCacheForTests(): void {
  cache.clear()
}

export async function getAccessToken(scope: string): Promise<string> {
  const hit = cache.get(scope)
  if (hit && hit.expiresAt - 60_000 > Date.now()) return hit.token
  const { email, key } = credentials()
  const assertion = buildAssertion(email, key, scope, Math.floor(Date.now() / 1000))
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new SiteDataConfigError(`Google token exchange failed (${res.status})`)
  const body = (await res.json()) as { access_token?: string; expires_in?: number }
  if (!body.access_token) throw new SiteDataConfigError('Google token exchange returned no token')
  cache.set(scope, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 })
  return body.access_token
}

export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** JSON call to a Google API with the service-account token for `scope`. */
export async function googleJson<T>(scope: string, url: string, body?: unknown): Promise<T> {
  const token = await getAccessToken(scope)
  const res = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) {
    let message = `Google API ${res.status}`
    try {
      const err = (await res.json()) as { error?: { message?: string } }
      if (err.error?.message) message = `${message}: ${err.error.message.slice(0, 200)}`
    } catch {
      // non-JSON error body
    }
    throw new GoogleApiError(res.status, message)
  }
  return (await res.json()) as T
}
