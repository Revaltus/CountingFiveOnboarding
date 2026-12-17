export const ARTICLE_STATUSES = ['draft', 'in_review', 'approved', 'retired'] as const
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number]

export const ARTICLE_SOURCES = ['import', 'promoted', 'generated'] as const
export type ArticleSource = (typeof ARTICLE_SOURCES)[number]

export const LOCK_TYPES = ['fact', 'section'] as const
export type LockType = (typeof LOCK_TYPES)[number]

export const LOCK_KINDS = ['number', 'percent', 'currency', 'date', 'citation', 'source', 'quote', 'table', 'legal', 'other'] as const
export type LockKind = (typeof LOCK_KINDS)[number]

export const TAG_KINDS = ['industry', 'category', 'service', 'audience'] as const
export type TagKind = (typeof TAG_KINDS)[number]

export const EVENT_ACTIONS = [
  'created', 'edited', 'locks_changed', 'tags_changed', 'details_changed',
  'leak_checked', 'submitted', 'approved', 'rejected', 'retired', 'restored',
  'sent', 'lock_override',
] as const
export type EventAction = (typeof EVENT_ACTIONS)[number]

// A lock as the checker and the prompt builder see it.
export interface ArticleLock {
  lockType: LockType
  kind: LockKind
  exactText: string
  normalizedValue: string | null
  contextAnchor: string | null
}

export interface PromotedSourceRef {
  sessionId: string
  resourceIdeaId: string
  path: string
  batchId?: string | null
}

export interface LeakMatch {
  term: string
  category: 'firm' | 'person' | 'city' | 'phone' | 'email' | 'domain'
  excerpt: string
}

export function isLockKind(v: unknown): v is LockKind {
  return typeof v === 'string' && (LOCK_KINDS as readonly string[]).includes(v)
}

export function isTagKind(v: unknown): v is TagKind {
  return typeof v === 'string' && (TAG_KINDS as readonly string[]).includes(v)
}

export function isArticleStatus(v: unknown): v is ArticleStatus {
  return typeof v === 'string' && (ARTICLE_STATUSES as readonly string[]).includes(v)
}
