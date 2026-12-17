import { lockPresent } from './facts'
import type { ArticleLock } from './types'

export interface CarriedLocks<T extends ArticleLock> {
  // Still in the new body: carried to the new version as-is (keeps its state).
  carried: T[]
  // Gone or changed in the new body: dropped, listed so the author re-confirms.
  dropped: T[]
}

// Carry the previous version's locks onto an edited body. A lock carries when
// its value is still present; for a fact, if its context anchor survived too
// it's clearly the same fact, and if not it still carries (the value is what
// is protected). A lock whose value is gone is dropped and reported.
export function carryLocks<T extends ArticleLock>(locks: T[], newBody: string): CarriedLocks<T> {
  const carried: T[] = []
  const dropped: T[] = []
  for (const l of locks) {
    if (lockPresent(l, newBody)) carried.push(l)
    else dropped.push(l)
  }
  return { carried, dropped }
}

// Words either side of a span, stored with a lock as its context anchor.
export function anchorFor(body: string, exactText: string, radius = 48): string | null {
  const i = body.indexOf(exactText)
  if (i < 0) return null
  const before = body.slice(Math.max(0, i - radius), i)
  const after = body.slice(i + exactText.length, i + exactText.length + radius)
  return `${before}⟦${exactText}⟧${after}`.replace(/\s+/g, ' ').trim()
}
