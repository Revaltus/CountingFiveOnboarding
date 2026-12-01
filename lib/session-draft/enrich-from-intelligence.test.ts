import { describe, expect, it } from 'vitest'
import type { AuditIntelligence } from '@/types/audit-result'
import type { SessionSchema } from '@/types/session-schema'
import { enrichSchemaFromIntelligence } from './enrich-from-intelligence'

function baseSchema(): SessionSchema {
  return {
    business: {
      name: 'Acme', tagline: '', positioningOption: '', positioningStatement: '', foundingYear: '',
      firmHistory: '', idealClients: [], geographicScope: '', clientAgeRanges: [], customerNeeds: '',
      customerDescription: '', differentiators: '', affiliations: [], clientSuccessStories: [],
      clientMixBreakdown: '', howClientsFind: '', pricing: '', growthGoals: '',
    },
    team: [{ name: 'Jane Doe', title: 'Partner', certifications: [], bio: '', specializations: [] }],
    services: [{ name: 'Tax Planning', description: 'x', offerings: [] }],
    niches: [],
    content_gaps: { nicheGaps: [], authorityGaps: [], conversionGaps: [], teamExpertiseGaps: [] },
  }
}

function intel(over: Partial<AuditIntelligence> = {}): AuditIntelligence {
  return {
    niche_services: {
      detected_niches: [], invisible_niches: [], top_improvements: [],
      services_analysis: [
        { service: 'tax planning', clarity: '', framing: '', audience: '', rewrite_direction: 'Lead with proactive strategy.' },
      ],
    } as unknown as AuditIntelligence['niche_services'],
    tech_stack: {
      cms: 'WordPress', page_builder: 'Elementor', hosting: 'WP Engine', frameworks: ['jQuery'],
      risk_flags: [], commentary: 'Standard WP stack.',
    },
    domain: { registered: '2008-04-01', age_years: 18, last_updated: '2026-05-01' },
    content_library: { total_pieces: 12, formats: [{ type: 'blog', count: 12, cadence: 'monthly' }], syndication_assessment: '', recommendations: ['Start a newsletter'] },
    competitive: { keyword_rankings: [{ keyword: 'austin cpa', rank: 7, note: '' }], ai_search_presence: 'none', local_seo: 'weak' } as unknown as AuditIntelligence['competitive'],
    narrative: {
      executive_summary: 'Solid firm, thin web presence.',
      section_commentary: {},
      recommendations: [{ title: 'Rebuild services pages', business_impact: '', counting_five_help: '', priority: 'high' as never }],
    },
    digital_intelligence: {
      personnel: [
        { name: 'Jane Doe', role: 'Partner', footprint: 'high' as never, associations: ['AICPA'], notes: '' },
        { name: 'New Person', role: 'Manager', footprint: 'low' as never, associations: ['TXCPA'], notes: 'Found on LinkedIn' },
      ],
      reputation: { sentiment: '', ratings: [], praise_themes: [], concern_themes: [] },
      affiliations: [], content_footprint: [], social_presence: [],
      niche_gap: { external: [], on_site: [], unleveraged: [] },
    },
    ...over,
  }
}

describe('enrichSchemaFromIntelligence — audit carry-over', () => {
  it('maps rewrite_direction onto the matching service by name', () => {
    const s = baseSchema()
    enrichSchemaFromIntelligence(s, intel())
    expect(s.services?.[0].rewriteDirection).toBe('Lead with proactive strategy.')
  })

  it('adds detected niches with their audit signal and backfills signal onto an already-drafted niche', () => {
    const s = baseSchema()
    // Simulate an AI-drafted niche the audit also detected (no signal yet).
    s.niches = [{ name: 'Dental', description: '', icp: '', painPoints: '', valueProp: '' }]
    const withNiches = intel()
    ;(withNiches.niche_services as unknown as { detected_niches: unknown }).detected_niches = [
      { name: 'Dental', signal: 'strong', note: 'x' },
      { name: 'Construction', signal: 'weak', note: 'thin coverage' },
    ]
    enrichSchemaFromIntelligence(s, withNiches)
    const dental = s.niches?.find((n) => n.name === 'Dental')
    const construction = s.niches?.find((n) => n.name === 'Construction')
    expect(dental?.signal).toBe('strong') // backfilled onto existing
    expect(construction?.signal).toBe('weak') // carried onto new
  })

  it('merges associations into an existing roster member and adds new personnel with associations', () => {
    const s = baseSchema()
    enrichSchemaFromIntelligence(s, intel())
    const jane = s.team?.find((t) => t.name === 'Jane Doe')
    expect(jane?.associations).toEqual(['AICPA'])
    const np = s.team?.find((t) => t.name === 'New Person')
    expect(np).toBeDefined()
    expect(np?.associations).toEqual(['TXCPA'])
  })

  it('seeds the registration date but not hosting into technical fields', () => {
    const s = baseSchema()
    enrichSchemaFromIntelligence(s, intel())
    expect(s.technical && 'hostingProvider' in s.technical).toBe(false)
    expect(s.technical?.registrationDate).toBe('2008-04-01')
  })

  it('captures un-typed intel into _meta.audit_context', () => {
    const s = baseSchema()
    enrichSchemaFromIntelligence(s, intel())
    const ctx = s._meta?.audit_context
    expect(ctx?.narrative?.executiveSummary).toBe('Solid firm, thin web presence.')
    expect(ctx?.narrative?.recommendations).toEqual(['Rebuild services pages'])
    expect(ctx?.techStack?.cms).toBe('WordPress')
    expect(ctx?.domain?.ageYears).toBe(18)
    expect(ctx?.contentLibrary?.totalPieces).toBe(12)
    expect(ctx?.competitive?.keywordRankings?.[0].keyword).toBe('austin cpa')
  })

  it('maps audit-discovered competitors into business.competitors', () => {
    const s = baseSchema()
    enrichSchemaFromIntelligence(s, intel({
      competitors: {
        competitors: [
          { name: 'Smith CPA', location: 'Austin, TX', size: '', nicheClaim: 'dental', positioningNotes: '' },
        ],
      },
    }))
    expect(s.business?.competitors?.[0].name).toBe('Smith CPA')
    expect(s.business?.competitors?.[0].nicheClaim).toBe('dental')
  })

  it('does not create audit_context when no relevant intel is present', () => {
    const s = baseSchema()
    enrichSchemaFromIntelligence(s, {
      digital_intelligence: {
        personnel: [], reputation: { sentiment: '', ratings: [], praise_themes: [], concern_themes: [] },
        affiliations: [], content_footprint: [], social_presence: [],
        niche_gap: { external: [], on_site: [], unleveraged: [] },
      },
    })
    expect(s._meta?.audit_context).toBeUndefined()
  })
})

import type { SocialPresenceReport } from '@/types/audit-result'

function socialReport(): SocialPresenceReport {
  return {
    profiles: [
      {
        platform: 'google_business',
        url: 'https://maps.google.com/?cid=1',
        status: 'active',
        metrics: { rating: 4.6, reviewCount: 30 },
        usefulness: 'high',
        roomForImprovement: 'Keep reviews fresh.',
        source: 'places_api',
      },
      {
        platform: 'linkedin',
        url: 'https://linkedin.com/company/acme',
        status: 'active',
        metrics: { pageType: 'company', followerCount: 500 },
        usefulness: 'medium',
        roomForImprovement: 'Post weekly.',
        source: 'ai',
      },
    ],
    hasGbp: true,
    hasLinkedIn: true,
    missingRequired: [],
    summary: '2 of 2 channels present.',
  }
}

describe('enrichSchemaFromIntelligence — social & local presence', () => {
  it('seeds the dedicated component and enriches the shared typed homes', () => {
    const s = baseSchema()
    s.culture = { missionVisionValues: '', teamDescription: '', socialMediaChannels: [] }
    s.locations = [{ name: 'HQ', street: '', line2: '', city: 'Austin', state: 'TX', zip: '', phone: '', fax: '', email: '', hours: {} }]
    enrichSchemaFromIntelligence(s, intel({ social_presence: socialReport() }))

    expect(s.socialPresence?.profiles).toHaveLength(2)
    expect(s.business?.googleBusinessProfile?.url).toBe('https://maps.google.com/?cid=1')
    expect(s.business?.googleBusinessProfile?.usefulness).toBe('high')
    expect(s.culture?.linkedIn?.url).toBe('https://linkedin.com/company/acme')
    expect(s.culture?.socialMediaChannels).toContain('https://linkedin.com/company/acme')
    expect(s.locations?.[0].gbpUrl).toBe('https://maps.google.com/?cid=1')
  })

  it('does not overwrite an existing GBP / LinkedIn value from the draft', () => {
    const s = baseSchema()
    s.business!.googleBusinessProfile = { url: 'https://existing.example/gbp', usefulness: 'low' }
    s.culture = {
      missionVisionValues: '', teamDescription: '', socialMediaChannels: [],
      linkedIn: { url: 'https://existing.example/li', usefulness: 'low' },
    }
    enrichSchemaFromIntelligence(s, intel({ social_presence: socialReport() }))

    expect(s.business?.googleBusinessProfile?.url).toBe('https://existing.example/gbp')
    expect(s.culture?.linkedIn?.url).toBe('https://existing.example/li')
    // The component is still seeded regardless.
    expect(s.socialPresence?.profiles).toHaveLength(2)
  })
})
