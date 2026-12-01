import { describe, expect, it } from 'vitest'
import { draftDecision, rescueRun, type DraftCandidate } from './auto-draft'

const c: DraftCandidate = { sessionId: 's', launchDate: '2026-08-18', connected: ['gsc', 'ga4'], liveSiteUrl: 'https://firm.com' }
const have = new Set(['gsc:2026-11', 'ga4:2026-11'])

describe('draftDecision', () => {
  it('drafts once every connected Google source has the month', () => {
    expect(draftDecision(c, '2026-11', have)).toEqual({ draft: true })
    expect(draftDecision(c, '2026-11', new Set(['gsc:2026-11']))).toMatchObject({ draft: false, reason: 'month not captured yet' })
  })
  it('waits for launch + a live URL', () => {
    expect(draftDecision({ ...c, launchDate: '2026-12-01' }, '2026-11', have)).toMatchObject({ draft: false })
    expect(draftDecision({ ...c, launchDate: null }, '2026-11', have)).toMatchObject({ draft: false })
    expect(draftDecision({ ...c, liveSiteUrl: null }, '2026-11', have)).toMatchObject({ draft: false })
  })
  it('Bing alone is not enough', () => {
    expect(draftDecision({ ...c, connected: ['bing'] }, '2026-11', new Set(['bing:2026-11']))).toMatchObject({ draft: false })
  })
})

describe('rescueRun', () => {
  const now = new Date('2026-12-06T09:00:00Z')
  const r = (status: string, attempts: number, createdMinAgo: number) => ({
    id: 'r', status, attempts, created_at: new Date(now.getTime() - createdMinAgo * 60_000).toISOString(),
  })
  it('re-triggers a run that never started or failed with attempts left', () => {
    expect(rescueRun(r('queued', 0, 30), now)).toBe(true)
    expect(rescueRun(r('queued', 0, 2), now)).toBe(false)
    expect(rescueRun(r('error', 2, 60), now)).toBe(true)
    expect(rescueRun(r('error', 5, 60), now)).toBe(false)
  })
  it('leaves running, draft and published reports alone', () => {
    for (const s of ['running', 'draft', 'published']) expect(rescueRun(r(s, 1, 600), now)).toBe(false)
  })
})
