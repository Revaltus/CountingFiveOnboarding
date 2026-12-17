import type { ArticleStatus, EventAction } from './types'

export interface VersionAuthorship {
  versionCreatedBy: string | null
  // Actors of every content-changing event on this version.
  editors: Array<string | null>
}

// A byline / summary change saves a new version ('edited'); details_changed
// is only the internal fact dates.
const CONTENT_ACTIONS: EventAction[] = ['created', 'edited', 'locks_changed']

export function contentActorsOf(events: Array<{ action: string; actor: string | null }>): Array<string | null> {
  return events.filter((e) => (CONTENT_ACTIONS as string[]).includes(e.action)).map((e) => e.actor)
}

// Nobody approves a version they created or changed.
export function approvalBlockedReason(approverId: string, a: VersionAuthorship): string | null {
  if (a.versionCreatedBy === approverId || a.editors.includes(approverId)) {
    return 'You created or edited this version, so someone else must approve it.'
  }
  return null
}

// Allowed status moves. Editing an approved article puts it back in review
// (handled by the edit path, not here).
const TRANSITIONS: Record<ArticleStatus, ArticleStatus[]> = {
  draft: ['in_review', 'retired'],
  in_review: ['approved', 'draft', 'retired'],
  approved: ['retired'],
  retired: ['draft'],
}

export function canTransition(from: ArticleStatus, to: ArticleStatus): boolean {
  return TRANSITIONS[from].includes(to)
}

// Status after a content edit: an approved or in-review article goes (back) to
// review for the new version, while approved_version keeps the last approved
// one sendable. Drafts and retired articles keep their status.
export function statusAfterEdit(current: ArticleStatus): ArticleStatus {
  return current === 'approved' || current === 'in_review' ? 'in_review' : current
}

// Past its review date (Needs review). review_by is a plain YYYY-MM-DD date.
export function needsReview(reviewBy: string | null, today: string): boolean {
  return !!reviewBy && reviewBy < today
}
