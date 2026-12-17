'use client'

import { Fragment, useState } from 'react'
import Link from 'next/link'
import type { ArticleDetail } from '@/lib/approved-content/detail'
import { OVERLAP_WARN_THRESHOLD, type AdaptationCheckReport } from '@/lib/approved-content/adaptation-check'
import type { Json } from '@/types/database'
import { cardCls, formatDateTime, plural, sectionTitleCls } from './shared'

type Copy = ArticleDetail['copies'][number]

interface CopiesTableProps {
  copies: Copy[]
  approvedVersion: number | null
}

// The stored check is JSON; accept it only when it has the report's shape.
function toReport(j: Json | null): AdaptationCheckReport | null {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null
  const r = j as Record<string, Json | undefined>
  if (!Array.isArray(r.missingLocks) || !Array.isArray(r.changedSourceNumbers) || !Array.isArray(r.unsupportedNewNumbers)) {
    return null
  }
  return {
    missingLocks: (r.missingLocks as Json[])
      .filter((m): m is { [k: string]: Json } => !!m && typeof m === 'object' && !Array.isArray(m))
      .map((m) => ({
        lockType: m.lockType === 'section' ? 'section' : 'fact',
        kind: (typeof m.kind === 'string' ? m.kind : 'other') as AdaptationCheckReport['missingLocks'][number]['kind'],
        exactText: typeof m.exactText === 'string' ? m.exactText : '',
      })),
    changedSourceNumbers: (r.changedSourceNumbers as Json[]).filter((x): x is string => typeof x === 'string'),
    unsupportedNewNumbers: (r.unsupportedNewNumbers as Json[])
      .filter((m): m is { [k: string]: Json } => !!m && typeof m === 'object' && !Array.isArray(m))
      .map((m) => ({ raw: typeof m.raw === 'string' ? m.raw : '', excerpt: typeof m.excerpt === 'string' ? m.excerpt : '' })),
    sourceOverlap: typeof r.sourceOverlap === 'number' ? r.sourceOverlap : 0,
    passed: r.passed === true,
  }
}

const STATUS_STYLE: Record<string, string> = {
  complete: 'bg-success/10 text-success',
  error: 'bg-error/10 text-error',
  running: 'bg-brand-cyan/10 text-brand-cyan-dark',
  idle: 'bg-surface-subtle text-text-secondary',
}

const STATUS_LABEL: Record<string, string> = {
  complete: 'Drafted',
  error: 'Error',
  running: 'Writing',
  idle: 'Queued',
}

function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-badge px-2 py-0.5 font-heading text-[10.5px] font-semibold uppercase tracking-[0.04em] ${className}`}
    >
      {children}
    </span>
  )
}

function CheckSummary({ report, expanded, onToggle }: { report: AdaptationCheckReport | null; expanded: boolean; onToggle: () => void }) {
  if (!report) return <span className="font-body text-xs text-text-muted">Not checked yet</span>
  const hasDetail = report.missingLocks.length > 0 || report.changedSourceNumbers.length > 0 || report.unsupportedNewNumbers.length > 0
  const overlapPct = Math.round(report.sourceOverlap * 100)
  const highOverlap = report.sourceOverlap >= OVERLAP_WARN_THRESHOLD
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {report.missingLocks.length > 0 ? (
        <Badge className="bg-error/10 text-error">{plural(report.missingLocks.length, 'missing lock')}</Badge>
      ) : (
        <Badge className="bg-success/10 text-success">Locks kept</Badge>
      )}
      {report.changedSourceNumbers.length > 0 && (
        <Badge className="bg-warning/10 text-warning-strong">{plural(report.changedSourceNumbers.length, 'changed number')}</Badge>
      )}
      {report.unsupportedNewNumbers.length > 0 && (
        <Badge className="bg-warning/10 text-warning-strong">{plural(report.unsupportedNewNumbers.length, 'new number')}</Badge>
      )}
      <Badge className={highOverlap ? 'bg-warning/10 text-warning-strong' : 'bg-surface-subtle text-text-secondary'}>
        {overlapPct}% overlap
      </Badge>
      {hasDetail && (
        <button type="button" onClick={onToggle} className="font-heading text-xs font-semibold text-brand-cyan-dark hover:underline">
          {expanded ? 'Hide' : 'Details'}
        </button>
      )}
    </div>
  )
}

function CheckDetail({ report }: { report: AdaptationCheckReport }) {
  return (
    <div className="space-y-3 font-body text-xs text-text-primary">
      {report.missingLocks.length > 0 && (
        <div>
          <div className="font-heading font-semibold text-error">Locked text missing or changed</div>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">
            {report.missingLocks.map((m, i) => (
              <li key={i} className="break-words">
                {m.lockType === 'fact' ? 'Fact' : 'Passage'}: {m.exactText.length > 160 ? `${m.exactText.slice(0, 160)}…` : m.exactText}
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.changedSourceNumbers.length > 0 && (
        <div>
          <div className="font-heading font-semibold text-warning-strong">Unlocked source numbers that changed or vanished</div>
          <p className="mt-1">{report.changedSourceNumbers.join(', ')}</p>
        </div>
      )}
      {report.unsupportedNewNumbers.length > 0 && (
        <div>
          <div className="font-heading font-semibold text-warning-strong">New numbers not from the source or the client&apos;s profile</div>
          <ul className="mt-1 space-y-1">
            {report.unsupportedNewNumbers.map((n, i) => (
              <li key={i}>
                <span className="font-semibold">{n.raw}</span>
                {n.excerpt && <span className="text-text-secondary"> — “{n.excerpt}”</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export default function CopiesTable({ copies, approvedVersion }: CopiesTableProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const anyHighOverlap = copies.some((c) => {
    const r = toReport(c.check)
    return r !== null && r.sourceOverlap >= OVERLAP_WARN_THRESHOLD
  })

  return (
    <section className={`${cardCls} space-y-3`}>
      <h2 className={sectionTitleCls}>Client copies ({copies.length})</h2>
      {copies.length === 0 ? (
        <p className="font-body text-sm text-text-muted">This article hasn&apos;t been sent to any client yet.</p>
      ) : (
        <>
          {anyHighOverlap && (
            <p className="font-body text-xs text-warning-strong">
              A copy at {Math.round(OVERLAP_WARN_THRESHOLD * 100)}% overlap or more is close to the source and may read as
              duplicate content.
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-border-default bg-surface-header">
                  {['Firm', 'Version', 'Status', 'Check', 'Updated', ''].map((h) => (
                    <th key={h} className="px-3 py-2 font-heading text-[11px] font-semibold uppercase tracking-[0.04em] text-text-muted">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-default">
                {copies.map((c) => {
                  const report = toReport(c.check)
                  const isOpen = expanded.has(c.resourceIdeaId)
                  const older = approvedVersion !== null && c.version < approvedVersion
                  return (
                    <Fragment key={c.resourceIdeaId}>
                      <tr className="align-top">
                        <td className="px-3 py-2 font-body text-sm text-text-primary">
                          {c.firmName ?? 'Unknown client'}
                          {c.slug && <div className="font-body text-xs text-text-muted">{c.slug}</div>}
                        </td>
                        <td className="px-3 py-2 font-body text-sm text-text-primary whitespace-nowrap">
                          v{c.version}
                          {older && (
                            <div className="mt-0.5">
                              <Badge className="bg-warning/10 text-warning-strong">Older version</Badge>
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <Badge className={STATUS_STYLE[c.draftStatus ?? ''] ?? 'bg-surface-subtle text-text-secondary'}>
                            {STATUS_LABEL[c.draftStatus ?? ''] ?? c.draftStatus ?? 'Queued'}
                          </Badge>
                          {c.draftError && <div className="mt-1 max-w-xs font-body text-xs text-error break-words">{c.draftError}</div>}
                        </td>
                        <td className="px-3 py-2">
                          <CheckSummary report={report} expanded={isOpen} onToggle={() => toggle(c.resourceIdeaId)} />
                          {report && report.sourceOverlap >= OVERLAP_WARN_THRESHOLD && (
                            <div className="mt-1 font-body text-xs text-warning-strong">
                              Close to the source; may read as duplicate content.
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-body text-xs text-text-secondary whitespace-nowrap">
                          {c.updatedAt ? formatDateTime(c.updatedAt) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {c.slug && c.draftStatus === 'complete' && (
                            <Link
                              href={`/admin/content/${c.sessionId}/edit?path=${encodeURIComponent(`content/posts/${c.slug}.md`)}`}
                              className="mr-3 font-heading text-xs font-semibold text-brand-cyan-dark hover:underline"
                            >
                              Open post
                            </Link>
                          )}
                          {c.batchId && (
                            <Link
                              href={`/admin/blog-batch/${c.batchId}`}
                              className="font-heading text-xs font-semibold text-brand-cyan-dark hover:underline"
                            >
                              Batch
                            </Link>
                          )}
                        </td>
                      </tr>
                      {isOpen && report && (
                        <tr>
                          <td colSpan={6} className="bg-surface-subtle px-4 py-3">
                            <CheckDetail report={report} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
