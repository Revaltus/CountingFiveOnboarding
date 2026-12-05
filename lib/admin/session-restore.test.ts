import { describe, expect, it } from 'vitest'
import { findLiveDomainConflict, restoredStatus } from './session-restore'

const target = { id: 'old', website_url: 'https://www.tcburgin.com/' }

describe('findLiveDomainConflict', () => {
  it('finds a newer live session on the same domain, ignoring www/scheme/case', () => {
    const hit = findLiveDomainConflict(target, [
      { id: 'other', website_url: 'https://example.com', status: 'in_progress' },
      { id: 'new', website_url: 'http://TCBurgin.com', status: 'pending' },
    ])
    expect(hit?.id).toBe('new')
  })

  it('ignores archived sessions and the target itself', () => {
    expect(
      findLiveDomainConflict(target, [
        { id: 'old', website_url: 'https://tcburgin.com', status: 'archived' },
        { id: 'older', website_url: 'https://tcburgin.com', status: 'archived' },
      ]),
    ).toBeNull()
  })

  it('returns null when no other session shares the domain', () => {
    expect(
      findLiveDomainConflict(target, [{ id: 'x', website_url: 'https://tcburgin-c5.flywheelsites.com', status: 'completed' }]),
    ).toBeNull()
  })
})

describe('restoredStatus', () => {
  it('derives status from phase', () => {
    expect(restoredStatus(0)).toBe('pending')
    expect(restoredStatus(3)).toBe('in_progress')
    expect(restoredStatus(6)).toBe('in_progress')
    expect(restoredStatus(7)).toBe('completed')
  })
})
