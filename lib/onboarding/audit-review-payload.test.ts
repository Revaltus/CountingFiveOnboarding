import { describe, expect, it } from 'vitest'
import { coerceAuditReviewDraft } from './audit-review-payload'

const SID = '11111111-1111-1111-1111-111111111111'

describe('coerceAuditReviewDraft', () => {
  it('keeps valid decisions and drops malformed ones', () => {
    const d = coerceAuditReviewDraft(
      {
        services: [{ name: 'Tax', pageTreatment: 'block', parent: '/services', origin: 'site' }, { name: '', pageTreatment: 'page' }, { name: 'X', pageTreatment: 'nope' }],
        niches: 'not-an-array',
        subcategories: [{ niche: 'Dental', name: 'Payroll', pageTreatment: 'page' }],
        geo: { scope: 'local', areas: [{ city: 'Austin', state: 'TX', primary: true }, { city: '' }] },
        team: { keep: ['Jane'], remove: ['Bob'], add: [{ name: 'New', title: 'CPA' }] },
        callNotes: 'x'.repeat(30000),
        directives: 'junk',
      },
      SID,
      '2026-12-01T00:00:00Z',
    )
    expect(d.services).toEqual([{ name: 'Tax', pageTreatment: 'block', parent: '/services', origin: 'site' }])
    expect(d.niches).toEqual([])
    expect(d.subcategories).toEqual([{ niche: 'Dental', name: 'Payroll', pageTreatment: 'page' }])
    expect(d.geo).toEqual({ scope: 'local', areas: [{ city: 'Austin', state: 'TX', primary: true }] })
    expect(d.team).toEqual({ keep: ['Jane'], remove: ['Bob'], add: [{ name: 'New', title: 'CPA' }] })
    expect(d.callNotes).toHaveLength(20000)
    expect(d.directives).toEqual([])
    expect(d.savedAt).toBe('2026-12-01T00:00:00Z')
  })

  it('leaves team null when the section was not sent', () => {
    expect(coerceAuditReviewDraft({}, SID, 't').team).toBeNull()
  })
})
