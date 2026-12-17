import { createServerClient } from '@/lib/supabase/server'
import { splitFile } from '@/lib/editor/frontmatter'
import { extractNumbers, lockPresent } from './facts'
import { loadLocks, logEvent } from './store'
import type { ArticleLock } from './types'

export interface LockOverride {
  lockType: ArticleLock['lockType']
  oldValue: string
  // The edited passage where the fact used to be, or null when it was deleted.
  newPassage: string | null
  // Numbers in that passage that weren't there before (the replacement value).
  newValues: string[]
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function wordSet(s: string): Set<string> {
  return new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2))
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / (a.size + b.size - shared)
}

// The approved article a client post was written from, read from its front matter.
export function approvedRefOf(content: string): { articleId: string; version: number } | null {
  const { frontmatter } = splitFile(content)
  const id = frontmatter?.fields.approved_article_id?.trim()
  const version = Number(frontmatter?.fields.approved_version)
  if (!id || !/^[0-9a-f-]{36}$/i.test(id) || !Number.isInteger(version) || version < 1) return null
  return { articleId: id, version }
}

// Locked facts an edit removed or changed: present before, gone after. Pure.
export function detectLockOverrides(prevBody: string, nextBody: string, locks: ArticleLock[]): LockOverride[] {
  const nextSentences = sentences(nextBody)
  const out: LockOverride[] = []
  for (const lock of locks) {
    if (!lockPresent(lock, prevBody) || lockPresent(lock, nextBody)) continue
    const before = sentences(prevBody).find((s) => lockPresent(lock, s)) ?? lock.exactText
    const beforeWords = wordSet(before)
    let best: string | null = null
    let bestScore = 0.3
    for (const s of nextSentences) {
      const score = similarity(beforeWords, wordSet(s))
      if (score > bestScore) {
        best = s
        bestScore = score
      }
    }
    const oldNums = new Set(extractNumbers(before).map((n) => n.normalized))
    const newValues = best ? extractNumbers(best).filter((n) => !oldNums.has(n.normalized)).map((n) => n.raw) : []
    out.push({ lockType: lock.lockType, oldValue: lock.exactText, newPassage: best, newValues })
  }
  return out
}

// After a client editor saves a post that came from Approved content, log any
// locked fact it changed to the article's change log. The edit is allowed (the
// client owns their copy); never throws.
export async function recordLockOverrides(args: {
  sessionId: string
  path: string
  prevContent: string | null
  nextContent: string
  actor: string | null
}): Promise<number> {
  try {
    if (!args.prevContent || !/^content\/(drafts\/)?posts\//.test(args.path)) return 0
    const ref = approvedRefOf(args.nextContent) ?? approvedRefOf(args.prevContent)
    if (!ref) return 0
    const supabase = createServerClient()
    // Only a real copy counts: front matter is editable, so confirm this client
    // was actually sent that article before writing to its log.
    const { count } = await supabase
      .from('resource_ideas')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', args.sessionId)
      .eq('approved_article_id', ref.articleId)
    if (!count) return 0
    const locks = await loadLocks(supabase, ref.articleId, ref.version, { confirmedOnly: true })
    if (!locks.length) return 0
    const overrides = detectLockOverrides(splitFile(args.prevContent).body, splitFile(args.nextContent).body, locks)
    for (const o of overrides) {
      await logEvent(supabase, {
        articleId: ref.articleId,
        version: ref.version,
        actor: args.actor,
        action: 'lock_override',
        sessionId: args.sessionId,
        detail: { path: args.path, lockType: o.lockType, oldValue: o.oldValue, newValues: o.newValues, newPassage: o.newPassage },
      })
    }
    return overrides.length
  } catch (err) {
    console.warn('[approved-content] lock override check failed:', err)
    return 0
  }
}

// AI-editor note for a post written from Approved content: its locked facts are
// expert-approved, so the model keeps them unless the operator explicitly asks.
// Empty when the post isn't from the library or has no locks.
export async function approvedLockNote(content: string): Promise<string> {
  const ref = approvedRefOf(content)
  if (!ref) return ''
  try {
    const locks = await loadLocks(createServerClient(), ref.articleId, ref.version, { confirmedOnly: true })
    if (!locks.length) return ''
    const list = locks
      .slice(0, 60)
      .map((l) => `- ${l.lockType === 'section' ? 'passage' : 'fact'}: ${l.exactText.length > 160 ? `${l.exactText.slice(0, 160)}…` : l.exactText}`)
      .join('\n')
    return `APPROVED EXPERT CONTENT: this post was written from a reviewed library article. Keep these locked facts and passages exactly as they are. Change one only when the operator explicitly asks for that specific change, and then say in your reply that it was a locked fact:\n${list}`
  } catch (err) {
    console.warn('[approved-content] lock note unavailable:', err)
    return ''
  }
}
