'use client'

import Link from 'next/link'
import type { ArticleDetail, ArticleEvent } from '@/lib/approved-content/detail'
import { asRecord, asString, asStringArray, cardCls, formatDateTime, plural, sectionTitleCls } from './shared'

interface ChangeLogProps {
  events: ArticleEvent[]
  copies: ArticleDetail['copies']
}

const ACTION_LABEL: Record<string, string> = {
  created: 'Created',
  edited: 'Edited text',
  locks_changed: 'Changed locks',
  tags_changed: 'Changed tags',
  details_changed: 'Changed details',
  leak_checked: 'Checked for client details',
  submitted: 'Submitted for review',
  approved: 'Approved',
  rejected: 'Sent back',
  retired: 'Retired',
  restored: 'Restored',
  sent: 'Sent to clients',
  lock_override: 'Locked fact overridden',
}

const SOURCE_LABEL: Record<string, string> = {
  import: 'imported',
  promoted: 'promoted from a client post',
  generated: 'generated',
}

const STATUS_LABEL: Record<string, string> = {
  draft: 'draft',
  in_review: 'in review',
  approved: 'approved',
  retired: 'retired',
}

const DETAIL_FIELD_LABEL: Record<string, string> = {
  author_name: 'author',
  summary: 'summary',
  facts_as_of: 'facts as of',
  review_by: 'review by',
}

function short(s: string, max = 80): string {
  return s.length > max ? `${s.slice(0, max)}…` : s
}

function describe(e: ArticleEvent, firmBySession: Map<string, string>): React.ReactNode {
  const d = asRecord(e.detail)
  switch (e.action) {
    case 'created': {
      const source = asString(d.source)
      const parts = [source ? `Article ${SOURCE_LABEL[source] ?? source}` : 'Article created']
      if (typeof d.suggestedLocks === 'number' && d.suggestedLocks > 0) parts.push(`${plural(d.suggestedLocks, 'lock')} suggested`)
      if (typeof d.leaks === 'number' && d.leaks > 0) parts.push(`${plural(d.leaks, 'client detail')} left in the text`)
      return parts.join('; ')
    }
    case 'edited': {
      const parts: string[] = []
      if (typeof d.fromVersion === 'number') parts.push(`Saved from v${d.fromVersion}`)
      const dropped = asStringArray(d.droppedLocks)
      if (dropped.length) parts.push(`${plural(dropped.length, 'lock')} dropped: ${dropped.map((x) => `“${short(x, 40)}”`).join(', ')}`)
      const from = asString(d.statusFrom)
      const to = asString(d.statusTo)
      if (from && to && from !== to) parts.push(`status ${STATUS_LABEL[from] ?? from} → ${STATUS_LABEL[to] ?? to}`)
      return parts.join('; ')
    }
    case 'locks_changed': {
      const parts: string[] = []
      const added = asStringArray(d.added)
      const removed = asStringArray(d.removed)
      const confirmed = asStringArray(d.confirmed)
      if (added.length) parts.push(`added ${added.map((x) => `“${short(x, 40)}”`).join(', ')}`)
      if (removed.length) parts.push(`removed ${removed.map((x) => `“${short(x, 40)}”`).join(', ')}`)
      parts.push(`${confirmed.length} confirmed`)
      const to = asString(d.statusTo)
      if (to) parts.push(`status → ${STATUS_LABEL[to] ?? to}`)
      return parts.join('; ')
    }
    case 'tags_changed': {
      const tags = Array.isArray(d.tags) ? d.tags : []
      const labels = tags
        .map((t) => {
          const r = asRecord(t)
          const v = asString(r.value)
          return v ? `${asString(r.kind) ?? 'tag'}: ${v}` : null
        })
        .filter((x): x is string => !!x)
      return labels.length ? labels.join(', ') : 'All tags removed'
    }
    case 'details_changed': {
      const fields = Object.keys(asRecord(d.after)).map((k) => DETAIL_FIELD_LABEL[k] ?? k)
      return fields.length ? `Updated ${fields.join(', ')}` : null
    }
    case 'submitted':
    case 'approved':
    case 'rejected':
    case 'retired':
    case 'restored': {
      const note = asString(d.note)
      return note ? `“${note}”` : null
    }
    case 'sent': {
      const clients = asStringArray(d.clients)
      const skipped = asStringArray(d.skipped)
      const batchId = asString(d.batchId)
      return (
        <>
          {plural(clients.length, 'client')}
          {skipped.length ? `, ${skipped.length} skipped` : ''}
          {d.attribution === true ? ', with byline' : ''}
          {batchId && (
            <>
              {' · '}
              <Link href={`/admin/blog-batch/${batchId}`} className="font-heading font-semibold text-brand-cyan-dark hover:underline">
                Batch
              </Link>
            </>
          )}
        </>
      )
    }
    case 'lock_override': {
      const oldValue = asString(d.oldValue) ?? ''
      const newValues = asStringArray(d.newValues)
      const firm = e.sessionId ? firmBySession.get(e.sessionId) : undefined
      return `Client edit changed locked ${asString(d.lockType) === 'section' ? 'passage' : 'fact'} “${short(oldValue)}” → ${
        newValues.length ? newValues.map((v) => `“${short(v)}”`).join(', ') : 'removed'
      }${firm ? ` (${firm})` : ''}`
    }
    default:
      return null
  }
}

export default function ChangeLog({ events, copies }: ChangeLogProps) {
  const firmBySession = new Map<string, string>()
  for (const c of copies) if (c.firmName) firmBySession.set(c.sessionId, c.firmName)
  const sorted = [...events].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  return (
    <section className={`${cardCls} space-y-3`}>
      <h2 className={sectionTitleCls}>Change log</h2>
      {sorted.length === 0 ? (
        <p className="font-body text-sm text-text-muted">No changes recorded yet.</p>
      ) : (
        <ol className="max-h-[32rem] overflow-y-auto divide-y divide-border-default">
          {sorted.map((e) => {
            const detail = describe(e, firmBySession)
            return (
              <li key={e.id} className="py-2">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span
                    className={`font-heading text-sm font-semibold ${e.action === 'lock_override' ? 'text-warning-strong' : 'text-brand-navy'}`}
                  >
                    {ACTION_LABEL[e.action] ?? e.action}
                  </span>
                  {e.version !== null && <span className="font-body text-xs text-text-muted">v{e.version}</span>}
                  <span className="font-body text-xs text-text-secondary">
                    {e.actorName ?? (e.actor ? 'Unknown user' : 'System')} · {formatDateTime(e.createdAt)}
                  </span>
                </div>
                {detail && <div className="mt-0.5 font-body text-xs text-text-primary break-words">{detail}</div>}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
