// Per-client Measurement setup: the settings we keep in site_measurement_settings
// and the public subset written to the client repo as content/measurement.json.
//
// measurement-contract.ts is a BYTE COPY of the template's
// src/lib/content/measurement.ts (template 2026.09.16+). Every file we write is
// round-tripped through its parser first: the template ignores the WHOLE file on
// any invalid field, so a bad value would silently switch GA4 off on the site.
import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { parseMeasurementConfig, type MeasurementConfig, type ShortLink } from './measurement-contract'

export const MEASUREMENT_PATH = 'content/measurement.json'

export {
  SOCIAL_PLATFORMS,
  CHECKLIST_ITEMS,
  AI_CHANNEL_REGEX,
  type SocialPlatform,
  type ChecklistKey,
  type ChecklistState,
} from './measurement-constants'
import { SOCIAL_PLATFORMS } from './measurement-constants'

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const httpsUrl = z.string().trim().max(500).regex(/^https:\/\/[^\s'"<>]+$/, 'Must be an https:// URL')

// Accept a pasted <meta ... content="X"> tag as well as the bare code.
function metaContent(v: unknown): unknown {
  if (typeof v !== 'string') return v
  const m = /content\s*=\s*["']([^"']+)["']/i.exec(v)
  return (m ? m[1] : v).trim()
}
// Blank form fields mean "unset". (zod 4: the preprocess pipe itself must also
// be .optional(), or a missing key fails as "nonoptional".)
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional()).optional()

export const MeasurementSettingsSchema = z.object({
  ga4MeasurementId: optional(z.string().trim().regex(/^G-[A-Z0-9]{4,16}$/, 'GA4 measurement IDs look like G-XXXXXXXXXX')),
  ga4PropertyId: optional(z.string().trim().regex(/^\d{6,12}$/, 'The GA4 property ID is the numeric ID in Admin → Property details')),
  gtmId: optional(z.string().trim().regex(/^GTM-[A-Z0-9]{4,12}$/, 'GTM container IDs look like GTM-XXXXXX')),
  gscProperty: optional(
    z.string().trim().max(300).regex(/^(sc-domain:[a-z0-9.-]+|https?:\/\/[^\s]+)$/, 'Use sc-domain:example.com or a URL-prefix property')
  ),
  googleVerification: optional(
    z.preprocess(metaContent, z.string().regex(/^[A-Za-z0-9_-]{10,100}$/, 'Paste the Google verification code (or its meta tag)'))
  ),
  bingVerification: optional(
    z.preprocess(metaContent, z.string().regex(/^[A-Fa-f0-9]{16,64}$/, 'Paste the Bing msvalidate.01 code (or its meta tag)'))
  ),
  sendibleAccount: optional(z.string().trim().max(200)),
  socialProfiles: z
    .array(z.object({ platform: z.enum(SOCIAL_PLATFORMS), url: httpsUrl }))
    .max(30)
    .default([]),
  shortLinks: z
    .array(
      z.object({
        code: z.string().trim().regex(SLUG, 'Codes are lowercase letters, numbers and hyphens').max(64),
        to: z
          .string()
          .trim()
          .max(512)
          .regex(
            /^\/(?![/\\])[A-Za-z0-9\-._~%/]*(?:\?[A-Za-z0-9\-._~%=&]*)?(?:#[A-Za-z0-9\-._~%]*)?$/,
            'Destination must be a page path on this site, e.g. /services/tax (letters, numbers, - _ . ~ / only)'
          ),
        source: z.string().trim().regex(SLUG, 'Source is one lowercase spelling per platform, e.g. linkedin').max(40),
        campaign: optional(z.string().trim().regex(SLUG).max(64)),
      })
    )
    .max(500)
    .default([])
    .refine((links) => new Set(links.map((l) => l.code)).size === links.length, 'Short-link codes must be unique'),
  notes: optional(z.string().max(4000)),
})
export type MeasurementSettingsInput = z.input<typeof MeasurementSettingsSchema>
export type MeasurementSettings = z.output<typeof MeasurementSettingsSchema> & { indexNowKey: string }

export function newIndexNowKey(): string {
  return randomBytes(16).toString('hex')
}

// The public subset the template reads. Social profiles, Sendible, the GA4
// property id and notes stay in the DB.
export function buildRepoMeasurementFile(s: MeasurementSettings): string {
  const file: Record<string, unknown> = { version: 1 }
  if (s.ga4MeasurementId) file.ga4Id = s.ga4MeasurementId
  if (s.gtmId) file.gtmId = s.gtmId
  if (s.googleVerification) file.googleVerification = s.googleVerification
  if (s.bingVerification) file.bingVerification = s.bingVerification
  file.indexNowKey = s.indexNowKey
  if (s.shortLinks.length > 0) {
    file.shortLinks = s.shortLinks.map((l) => ({
      code: l.code,
      to: l.to,
      source: l.source,
      ...(l.campaign ? { campaign: l.campaign } : {}),
    }))
  }
  const text = JSON.stringify(file, null, 2) + '\n'
  assertTemplateAccepts(text, s)
  return text
}

function assertTemplateAccepts(text: string, s: MeasurementSettings): void {
  const parsed = parseMeasurementConfig(text)
  const expected: MeasurementConfig = {
    shortLinks: s.shortLinks.map((l): ShortLink => ({ code: l.code, to: l.to, source: l.source, campaign: l.campaign ?? l.code })),
  }
  if (s.ga4MeasurementId) expected.ga4Id = s.ga4MeasurementId
  if (s.gtmId) expected.gtmId = s.gtmId
  if (s.googleVerification) expected.googleVerification = s.googleVerification
  if (s.bingVerification) expected.bingVerification = s.bingVerification
  expected.indexNowKey = s.indexNowKey
  if (!isDeepStrictEqual(parsed, expected)) {
    throw new Error('measurement.json would be rejected by the site template')
  }
}

export function parseRepoMeasurementFile(text: string): MeasurementConfig | null {
  const parsed = parseMeasurementConfig(text)
  return parsed.indexNowKey || parsed.ga4Id || parsed.gtmId || parsed.shortLinks.length ? parsed : null
}
