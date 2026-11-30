import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MeasurementSettingsSchema,
  buildRepoMeasurementFile,
  newIndexNowKey,
  parseRepoMeasurementFile,
  type MeasurementSettings,
} from './measurement-file'

const settings = (input: unknown): MeasurementSettings => ({
  ...MeasurementSettingsSchema.parse(input),
  indexNowKey: '0123456789abcdef0123456789abcdef',
})

describe('MeasurementSettingsSchema', () => {
  it('treats blank strings as unset and defaults the lists', () => {
    expect(MeasurementSettingsSchema.parse({ ga4MeasurementId: '  ', notes: '' })).toEqual({
      socialProfiles: [],
      shortLinks: [],
    })
  })

  it('extracts the code from a pasted verification meta tag', () => {
    const s = MeasurementSettingsSchema.parse({
      googleVerification: '<meta name="google-site-verification" content="abcDEF_123-xyz" />',
      bingVerification: '<meta name="msvalidate.01" content="0123456789ABCDEF0123456789ABCDEF" />',
    })
    expect(s.googleVerification).toBe('abcDEF_123-xyz')
    expect(s.bingVerification).toBe('0123456789ABCDEF0123456789ABCDEF')
  })

  it.each([
    [{ shortLinks: [{ code: 'A', to: '/', source: 'x' }] }],
    [{ shortLinks: [{ code: 'a', to: 'https://evil.com', source: 'x' }] }],
    [{ shortLinks: [{ code: 'a', to: '//evil.com', source: 'x' }] }],
    [{ shortLinks: [{ code: 'a', to: '/guides/a:b', source: 'x' }] }],
    [{ shortLinks: [{ code: 'a', to: '/', source: 'x' }, { code: 'a', to: '/b', source: 'x' }] }],
    [{ socialProfiles: [{ platform: 'linkedin_company', url: 'http://linkedin.com/x' }] }],
    [{ gscProperty: 'example.com' }],
  ])('rejects %j', (input) => {
    expect(MeasurementSettingsSchema.safeParse(input).success).toBe(false)
  })
})

describe('buildRepoMeasurementFile', () => {
  it('writes only the public subset, accepted by the template parser', () => {
    const s = settings({
      ga4MeasurementId: 'G-ABC1234',
      ga4PropertyId: '123456789',
      sendibleAccount: 'acct-1',
      socialProfiles: [{ platform: 'linkedin_company', url: 'https://linkedin.com/company/x' }],
      shortLinks: [{ code: 'li-a', to: '/services', source: 'linkedin' }],
      notes: 'private',
    })
    const text = buildRepoMeasurementFile(s)
    const json = JSON.parse(text)
    expect(json).toEqual({
      version: 1,
      ga4Id: 'G-ABC1234',
      indexNowKey: '0123456789abcdef0123456789abcdef',
      shortLinks: [{ code: 'li-a', to: '/services', source: 'linkedin' }],
    })
    expect(parseRepoMeasurementFile(text)?.ga4Id).toBe('G-ABC1234')
  })

  it('mints 32-hex IndexNow keys', () => {
    expect(newIndexNowKey()).toMatch(/^[a-f0-9]{32}$/)
    expect(newIndexNowKey()).not.toBe(newIndexNowKey())
  })
})

// measurement-contract.ts must stay a byte copy of the template's parser.
const templateCopy = path.resolve(__dirname, '../../../counting-five-client-template/src/lib/content/measurement.ts')
describe.skipIf(!existsSync(templateCopy))('measurement contract mirror', () => {
  it('matches the template byte for byte', () => {
    expect(readFileSync(path.join(__dirname, 'measurement-contract.ts'), 'utf-8')).toBe(readFileSync(templateCopy, 'utf-8'))
  })
})
