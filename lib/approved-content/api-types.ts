import type { TagKind } from './types'

export interface ImportArticleRequest {
  title?: string
  body?: string
  authorName?: string | null
  summary?: string | null
  factsAsOf?: string | null
  reviewBy?: string | null
}

export interface SuggestDetailsRequest {
  title: string
  body: string
}

export interface SuggestDetailsResponse {
  title: string
  summary: string
}

export interface SaveVersionRequest {
  baseVersion?: number
  title?: string
  body?: string
}

export interface ArticleDetailsRequest {
  // Required with authorName / summary: the version the editor opened.
  baseVersion?: number
  authorName?: string | null
  summary?: string | null
  factsAsOf?: string | null
  reviewBy?: string | null
}

export interface LockPayload {
  lockType: 'fact' | 'section'
  kind: string
  exactText: string
  state: 'suggested' | 'confirmed'
}

export interface ReplaceLocksRequest {
  version?: number
  locks?: LockPayload[]
}

export interface ReplaceTagsRequest {
  tags?: Array<{ kind: TagKind; value: string }>
}

export type StatusAction = 'submit' | 'approve' | 'reject' | 'retire' | 'restore'

export interface StatusRequest {
  action?: StatusAction
  note?: string
}

export interface SendRequest {
  sessionIds?: string[]
  attribution?: boolean
}

export interface PromoteRequest {
  resourceIdeaIds?: string[]
}

export interface PromoteResult {
  resourceIdeaId: string
  articleId?: string
  leaks?: number
  error?: string
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

// YYYY-MM-DD, empty → null; undefined when the input is not a date.
export function parseDateField(v: unknown): string | null | undefined {
  if (v === null || v === '') return null
  if (typeof v !== 'string' || !ISO_DATE.test(v) || Number.isNaN(Date.parse(v))) return undefined
  return v
}

export function cleanText(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
}

export const MAX_ARTICLE_CHARS = 60_000

// Promotes per request (each runs two model calls; the route has 600s).
export const MAX_PROMOTE_PER_REQUEST = 6
