import { normalizeDomain } from '@/lib/audit'

// Restoring an archived session must not bring back a second live session for
// a site that has since been re-onboarded: the audit start-session dedup only
// looks at non-archived sessions, so a newer session may now own this domain.
// (GitHub repos can't collide here: content_jobs.github_repo is unique in the
// DB, so the archived job and any newer job never share a repo.)

export type RestoreCandidate = { id: string; website_url: string; status: string }

/** First other live (non-archived) session for the same normalized domain. */
export function findLiveDomainConflict(
  target: { id: string; website_url: string },
  others: RestoreCandidate[],
): RestoreCandidate | null {
  const domain = normalizeDomain(target.website_url)
  return (
    others.find(
      (s) => s.id !== target.id && s.status !== 'archived' && normalizeDomain(s.website_url) === domain,
    ) ?? null
  )
}

/** Status a restored session lands on, derived from its phase (approved can't
 *  be derived, so phase 7 restores land on completed). */
export function restoredStatus(currentPhase: number): 'pending' | 'in_progress' | 'completed' {
  if (currentPhase === 7) return 'completed'
  if (currentPhase === 0) return 'pending'
  return 'in_progress'
}
