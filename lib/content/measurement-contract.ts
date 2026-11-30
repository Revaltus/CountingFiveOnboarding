import { z } from 'zod'

/**
 * Per-site measurement config (content/measurement.json), written by the
 * onboarding app's Measurement setup. PURE module (no fs / next/cache) so it is
 * unit-testable and usable from next.config.ts. Any invalid field makes the whole
 * file unusable — never a partial config.
 */
export type ShortLink = { code: string; to: string; source: string; campaign: string }

export type MeasurementConfig = {
  ga4Id?: string
  gtmId?: string
  googleVerification?: string
  bingVerification?: string
  indexNowKey?: string
  shortLinks: ShortLink[]
}

export const EMPTY_MEASUREMENT: MeasurementConfig = { shortLinks: [] }

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const ShortLinkSchema = z.object({
  code: z.string().regex(SLUG).max(64),
  // Same-site path only: a leading "/" but not "//" (protocol-relative) or "/\"
  // keeps /r/<code> from becoming an open redirect. Allow-listed characters
  // only: Next parses redirect destinations as path-to-regexp patterns, so a
  // ":", "(", "*" etc. would fail the whole site's build.
  to: z
    .string()
    .regex(/^\/(?![/\\])[A-Za-z0-9\-._~%/]*(?:\?[A-Za-z0-9\-._~%=&]*)?(?:#[A-Za-z0-9\-._~%]*)?$/)
    .max(512),
  source: z.string().regex(SLUG).max(40),
  campaign: z.string().regex(SLUG).max(64).optional(),
})

const MeasurementSchema = z.object({
  version: z.literal(1),
  ga4Id: z.string().regex(/^G-[A-Z0-9]{4,16}$/).optional(),
  gtmId: z.string().regex(/^GTM-[A-Z0-9]{4,12}$/).optional(),
  googleVerification: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/).optional(),
  bingVerification: z.string().regex(/^[A-Fa-f0-9]{16,64}$/).optional(),
  indexNowKey: z.string().regex(/^[A-Za-z0-9-]{8,128}$/).optional(),
  shortLinks: z.array(ShortLinkSchema).max(500).optional(),
})

/** Parse measurement.json text. Never throws; EMPTY_MEASUREMENT when unusable. */
export function parseMeasurementConfig(text: string): MeasurementConfig {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return EMPTY_MEASUREMENT
  }
  const r = MeasurementSchema.safeParse(data)
  if (!r.success) return EMPTY_MEASUREMENT
  const codes = new Set<string>()
  const shortLinks: ShortLink[] = []
  for (const l of r.data.shortLinks ?? []) {
    if (codes.has(l.code)) return EMPTY_MEASUREMENT
    codes.add(l.code)
    shortLinks.push({ code: l.code, to: l.to, source: l.source, campaign: l.campaign ?? l.code })
  }
  const out: MeasurementConfig = { shortLinks }
  if (r.data.ga4Id) out.ga4Id = r.data.ga4Id
  if (r.data.gtmId) out.gtmId = r.data.gtmId
  if (r.data.googleVerification) out.googleVerification = r.data.googleVerification
  if (r.data.bingVerification) out.bingVerification = r.data.bingVerification
  if (r.data.indexNowKey) out.indexNowKey = r.data.indexNowKey
  return out
}

/** `/r/<code>` → destination with UTM params appended (temporary, so a code can be repointed). */
export function buildShortLinkRedirects(
  links: ShortLink[]
): Array<{ source: string; destination: string; permanent: false }> {
  return links.map((l) => {
    const [pathAndQuery, hash] = l.to.split('#', 2)
    const sep = pathAndQuery.includes('?') ? '&' : '?'
    const utm = `utm_source=${l.source}&utm_medium=social&utm_campaign=${l.campaign}`
    return {
      source: `/r/${l.code}`,
      destination: `${pathAndQuery}${sep}${utm}${hash !== undefined ? `#${hash}` : ''}`,
      permanent: false,
    }
  })
}
