'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { CONTENT_TYPES, isContentType } from '@/lib/content/content-types'
import type { PromoteCandidate } from '@/lib/approved-content/promote'
import type { PromoteRequest, PromoteResult } from '@/lib/approved-content/api-types'

export interface FilterOption {
  id: string
  label: string
}

interface Filters {
  sessionId: string
  batchId: string
  from: string
  to: string
  q: string
}

interface Props {
  initialCandidates: PromoteCandidate[]
  clients: FilterOption[]
  batches: FilterOption[]
  chunkSize: number
}

type RowState = { kind: 'queued' } | { kind: 'running' } | { kind: 'done'; result: PromoteResult }

type Group =
  | { kind: 'batch'; batchId: string; batchTitle: string; items: PromoteCandidate[] }
  | { kind: 'single'; item: PromoteCandidate }

const EMPTY_FILTERS: Filters = { sessionId: '', batchId: '', from: '', to: '', q: '' }
const INPUT =
  'border border-border-default rounded-card px-3 py-1.5 text-sm font-body text-text-primary bg-surface-card focus:outline-none focus:border-brand-cyan'
const LABEL = 'block font-heading text-[11px] font-semibold text-text-secondary mb-1'

function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function typeLabel(t: string): string {
  return isContentType(t) ? CONTENT_TYPES[t].uiLabel : t
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown }
    return typeof data.error === 'string' && data.error ? data.error : fallback
  } catch {
    return fallback
  }
}

// Posts from the same batch are siblings: the same idea written for several
// clients. They're grouped so the operator promotes the strongest one only.
function groupCandidates(list: PromoteCandidate[]): Group[] {
  const byBatch = new Map<string, PromoteCandidate[]>()
  for (const c of list) if (c.batchId) byBatch.set(c.batchId, [...(byBatch.get(c.batchId) ?? []), c])
  const groups: Group[] = []
  const seen = new Set<string>()
  for (const c of list) {
    const siblings = c.batchId ? byBatch.get(c.batchId) ?? [] : []
    if (c.batchId && siblings.length > 1) {
      if (seen.has(c.batchId)) continue
      seen.add(c.batchId)
      groups.push({ kind: 'batch', batchId: c.batchId, batchTitle: c.batchTitle ?? 'Untitled batch', items: siblings })
    } else {
      groups.push({ kind: 'single', item: c })
    }
  }
  return groups
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

export default function PromoteFinder({ initialCandidates, clients, batches, chunkSize }: Props) {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [candidates, setCandidates] = useState<PromoteCandidate[]>(initialCandidates)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const [running, setRunning] = useState(false)
  const [runState, setRunState] = useState<Map<string, RowState>>(new Map())
  const [runTitles, setRunTitles] = useState<Map<string, { title: string; firm: string }>>(new Map())
  const [runProgress, setRunProgress] = useState<{ group: number; groups: number } | null>(null)

  useEffect(() => {
    if (!running) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [running])

  async function load(next: Filters) {
    setLoading(true)
    setLoadError(null)
    const params = new URLSearchParams()
    if (next.sessionId) params.set('sessionId', next.sessionId)
    if (next.batchId) params.set('batchId', next.batchId)
    if (next.from) params.set('from', next.from)
    if (next.to) params.set('to', next.to)
    if (next.q.trim()) params.set('q', next.q.trim())
    try {
      const res = await fetch(`/api/approved-content/promote?${params.toString()}`, { cache: 'no-store' })
      if (!res.ok) {
        setLoadError(await errorText(res, 'Could not load client posts'))
        return
      }
      const data = (await res.json()) as { candidates: PromoteCandidate[] }
      setCandidates(data.candidates)
      const visible = new Set(data.candidates.filter((c) => !c.promotedArticleId).map((c) => c.resourceIdeaId))
      setSelected((prev) => new Set([...prev].filter((id) => visible.has(id))))
    } catch {
      setLoadError('Could not load client posts. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  function applyFilter(patch: Partial<Filters>, immediate = true) {
    const next = { ...filters, ...patch }
    setFilters(next)
    if (immediate) void load(next)
  }

  const groups = useMemo(() => groupCandidates(candidates), [candidates])

  // Batches with more than one sibling selected — a warning, not a block.
  const overSelectedBatches = useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of candidates) {
      if (c.batchId && selected.has(c.resourceIdeaId)) counts.set(c.batchId, (counts.get(c.batchId) ?? 0) + 1)
    }
    return new Set([...counts].filter(([, n]) => n > 1).map(([id]) => id))
  }, [candidates, selected])

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function promote() {
    const ids = candidates.filter((c) => selected.has(c.resourceIdeaId) && !c.promotedArticleId).map((c) => c.resourceIdeaId)
    if (!ids.length) return
    const titles = new Map(candidates.map((c) => [c.resourceIdeaId, { title: c.title, firm: c.firmName }]))
    setRunTitles(titles)
    setRunState(new Map(ids.map((id) => [id, { kind: 'queued' } as RowState])))
    setRunning(true)
    const parts = chunk(ids, chunkSize)
    try {
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        setRunProgress({ group: i + 1, groups: parts.length })
        setRunState((prev) => {
          const next = new Map(prev)
          for (const id of part) next.set(id, { kind: 'running' })
          return next
        })
        let results: PromoteResult[]
        try {
          const payload: PromoteRequest = { resourceIdeaIds: part }
          const res = await fetch('/api/approved-content/promote', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (res.ok) {
            results = ((await res.json()) as { results: PromoteResult[] }).results
          } else {
            const msg = await errorText(res, 'Could not promote these posts')
            results = part.map((id) => ({ resourceIdeaId: id, error: msg }))
          }
        } catch {
          results = part.map((id) => ({
            resourceIdeaId: id,
            error: 'The request did not finish. Refresh to see whether it was promoted before trying again.',
          }))
        }
        const byId = new Map(results.map((r) => [r.resourceIdeaId, r]))
        setRunState((prev) => {
          const next = new Map(prev)
          for (const id of part) {
            next.set(id, {
              kind: 'done',
              result: byId.get(id) ?? { resourceIdeaId: id, error: 'No result came back for this post.' },
            })
          }
          return next
        })
      }
    } finally {
      setRunning(false)
      setRunProgress(null)
      setSelected(new Set())
      await load(filters)
    }
  }

  const selectedCount = selected.size
  const groupsNeeded = Math.ceil(selectedCount / chunkSize)

  return (
    <div className="space-y-5">
      {/* Filters */}
      <form
        className="bg-surface-card border border-border-default rounded-xl p-4 shadow-subtle flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void load(filters)
        }}
      >
        <div>
          <label htmlFor="pf-client" className={LABEL}>
            Client
          </label>
          <select
            id="pf-client"
            className={`${INPUT} w-52`}
            value={filters.sessionId}
            onChange={(e) => applyFilter({ sessionId: e.target.value })}
            disabled={running}
          >
            <option value="">All clients</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="pf-batch" className={LABEL}>
            Batch
          </label>
          <select
            id="pf-batch"
            className={`${INPUT} w-60`}
            value={filters.batchId}
            onChange={(e) => applyFilter({ batchId: e.target.value })}
            disabled={running}
          >
            <option value="">Any batch (or none)</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="pf-from" className={LABEL}>
            From
          </label>
          <input
            id="pf-from"
            type="date"
            className={INPUT}
            value={filters.from}
            onChange={(e) => applyFilter({ from: e.target.value })}
            disabled={running}
          />
        </div>
        <div>
          <label htmlFor="pf-to" className={LABEL}>
            To
          </label>
          <input
            id="pf-to"
            type="date"
            className={INPUT}
            value={filters.to}
            onChange={(e) => applyFilter({ to: e.target.value })}
            disabled={running}
          />
        </div>
        <div className="flex-1 min-w-[200px]">
          <label htmlFor="pf-q" className={LABEL}>
            Title
          </label>
          <input
            id="pf-q"
            type="search"
            className={`${INPUT} w-full`}
            value={filters.q}
            placeholder="Search titles, then press Enter"
            onChange={(e) => applyFilter({ q: e.target.value }, false)}
            disabled={running}
          />
        </div>
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={running || loading}
            className="rounded-pill border border-brand-cyan text-brand-cyan-dark font-heading font-semibold text-xs px-3.5 py-1.5 transition-all hover:bg-brand-cyan/10 disabled:border-border-strong disabled:text-text-muted disabled:cursor-not-allowed"
          >
            Search
          </button>
          <button
            type="button"
            disabled={running || loading}
            onClick={() => {
              setFilters(EMPTY_FILTERS)
              void load(EMPTY_FILTERS)
            }}
            className="rounded-pill border border-border-default text-text-secondary font-heading font-semibold text-xs px-3.5 py-1.5 hover:bg-surface-subtle disabled:cursor-not-allowed"
          >
            Clear
          </button>
        </div>
      </form>

      {loadError && <p className="rounded-card bg-error/10 px-3 py-2 font-body text-sm text-error">{loadError}</p>}

      {/* Action bar */}
      <div className="sticky top-0 z-10 bg-surface-page/95 backdrop-blur py-2 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={promote}
          disabled={running || selectedCount === 0}
          className="rounded-pill bg-brand-cyan text-text-inverse font-heading font-semibold text-sm px-5 py-2 shadow-cyan-base transition-all hover:-translate-y-px hover:bg-brand-cyan-dark hover:shadow-cyan-glow disabled:bg-border-strong disabled:shadow-none disabled:translate-y-0 disabled:cursor-not-allowed"
        >
          {running
            ? `Promoting${runProgress ? ` (group ${runProgress.group} of ${runProgress.groups})` : ''}…`
            : selectedCount === 0
              ? 'Promote posts'
              : `Promote ${selectedCount} ${selectedCount === 1 ? 'post' : 'posts'}`}
        </button>
        {selectedCount > 0 && !running && (
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="font-body text-xs text-brand-cyan-dark hover:underline"
          >
            Clear selection
          </button>
        )}
        <span className="font-body text-xs text-text-muted">
          {loading
            ? 'Loading…'
            : `${candidates.length} post${candidates.length === 1 ? '' : 's'}. Posts are promoted ${chunkSize} at a time; each group takes 1–3 minutes${
                selectedCount > chunkSize ? ` (${groupsNeeded} groups for this selection)` : ''
              }.`}
        </span>
        {overSelectedBatches.size > 0 && (
          <span className="w-full rounded-card bg-warning/10 border border-warning/40 px-3 py-1.5 font-body text-xs text-warning-strong">
            You selected more than one post from the same batch. They&rsquo;re versions of the same idea, so promoting
            them all creates near-duplicate drafts. Keep only the strongest one unless you mean to compare them.
          </span>
        )}
      </div>

      {runState.size > 0 && <RunResults state={runState} titles={runTitles} running={running} />}

      {/* Candidates */}
      {candidates.length === 0 && !loading ? (
        <div className="text-center py-16 text-text-muted font-body bg-surface-card border border-border-default rounded-xl">
          No finished client posts match these filters.
        </div>
      ) : (
        <div className={`space-y-3 ${loading ? 'opacity-60' : ''}`}>
          {groups.map((g) =>
            g.kind === 'batch' ? (
              <div
                key={`b-${g.batchId}`}
                className={`bg-surface-card border rounded-xl shadow-subtle overflow-hidden ${
                  overSelectedBatches.has(g.batchId) ? 'border-warning' : 'border-border-default'
                }`}
              >
                <div className="px-4 py-3 bg-surface-header border-b border-border-default">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded-badge bg-brand-navy/10 px-2 py-0.5 font-heading text-[10.5px] font-semibold uppercase tracking-[0.04em] text-brand-navy">
                      Batch · {g.items.length} siblings
                    </span>
                    <span className="font-heading font-semibold text-sm text-brand-navy">{g.batchTitle}</span>
                  </div>
                  <p className="mt-1 font-body text-xs text-text-secondary">
                    Same batch: pick the strongest one to promote, not all of them.
                  </p>
                  {overSelectedBatches.has(g.batchId) && (
                    <p className="mt-1 font-body text-xs font-semibold text-warning-strong">
                      More than one sibling is selected.
                    </p>
                  )}
                </div>
                <ul className="divide-y divide-border-default">
                  {g.items.map((c) => (
                    <CandidateRow
                      key={c.resourceIdeaId}
                      c={c}
                      showFirmFirst
                      checked={selected.has(c.resourceIdeaId)}
                      disabled={running}
                      onToggle={toggle}
                    />
                  ))}
                </ul>
              </div>
            ) : (
              <div key={g.item.resourceIdeaId} className="bg-surface-card border border-border-default rounded-xl shadow-subtle overflow-hidden">
                <ul>
                  <CandidateRow
                    c={g.item}
                    checked={selected.has(g.item.resourceIdeaId)}
                    disabled={running}
                    onToggle={toggle}
                  />
                </ul>
              </div>
            ),
          )}
        </div>
      )}
    </div>
  )
}

function CandidateRow({
  c,
  checked,
  disabled,
  onToggle,
  showFirmFirst = false,
}: {
  c: PromoteCandidate
  checked: boolean
  disabled: boolean
  onToggle: (id: string) => void
  showFirmFirst?: boolean
}) {
  const promoted = !!c.promotedArticleId
  const inputId = `pc-${c.resourceIdeaId}`
  return (
    <li className={`flex items-start gap-3 px-4 py-3 ${promoted ? 'bg-surface-subtle/60' : 'hover:bg-surface-subtle/60'}`}>
      <input
        id={inputId}
        type="checkbox"
        className="mt-1 h-4 w-4 accent-brand-cyan"
        checked={checked && !promoted}
        disabled={disabled || promoted}
        onChange={() => onToggle(c.resourceIdeaId)}
      />
      <label htmlFor={inputId} className={`flex-1 min-w-0 ${promoted ? '' : 'cursor-pointer'}`}>
        {showFirmFirst ? (
          <>
            <span className="block font-heading font-semibold text-sm text-brand-navy">{c.firmName}</span>
            <span className="block font-body text-sm text-text-primary">{c.title}</span>
          </>
        ) : (
          <>
            <span className="block font-heading font-semibold text-sm text-brand-navy">{c.title}</span>
            <span className="block font-body text-sm text-text-secondary">{c.firmName}</span>
          </>
        )}
        <span className="mt-0.5 block font-body text-xs text-text-muted">
          {typeLabel(c.contentType)} · {formatDate(c.updatedAt)}
          {!showFirmFirst && c.batchTitle ? ` · Batch: ${c.batchTitle}` : ''}
        </span>
      </label>
      {promoted && (
        <Link
          href={`/admin/approved-content/${c.promotedArticleId}`}
          className="shrink-0 rounded-pill border border-success/40 bg-success/10 px-3 py-1 font-heading text-xs font-semibold text-success hover:bg-success/15"
        >
          Already promoted
        </Link>
      )}
    </li>
  )
}

function RunResults({
  state,
  titles,
  running,
}: {
  state: Map<string, RowState>
  titles: Map<string, { title: string; firm: string }>
  running: boolean
}) {
  const entries = [...state]
  const done = entries.filter(([, s]) => s.kind === 'done').length
  const ok = entries.filter(([, s]) => s.kind === 'done' && !!s.result.articleId).length
  return (
    <div className="bg-surface-card border border-border-default rounded-xl p-4 shadow-subtle" role="status" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-heading font-semibold text-sm text-brand-navy">
          {running ? `Promoting… ${done} of ${entries.length} done` : `Promoted ${ok} of ${entries.length}`}
        </h2>
        {running && (
          <span className="font-body text-xs text-text-muted">
            Each group of posts takes 1–3 minutes. Keep this page open.
          </span>
        )}
      </div>
      <ul className="mt-3 divide-y divide-border-default">
        {entries.map(([id, s]) => {
          const t = titles.get(id)
          return (
            <li key={id} className="py-2 flex flex-wrap items-start gap-x-3 gap-y-1">
              <div className="flex-1 min-w-[240px]">
                <span className="block font-body text-sm text-text-primary">{t?.title ?? id}</span>
                {t && <span className="block font-body text-xs text-text-muted">{t.firm}</span>}
              </div>
              <div className="font-body text-xs">
                {s.kind === 'queued' && <span className="text-text-muted">Waiting</span>}
                {s.kind === 'running' && <span className="text-brand-cyan-dark animate-pulse">Neutralizing and checking…</span>}
                {s.kind === 'done' && s.result.error && <span className="text-error">{s.result.error}</span>}
                {s.kind === 'done' && s.result.articleId && (
                  <span className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/admin/approved-content/${s.result.articleId}`}
                      className="font-heading font-semibold text-brand-cyan-dark hover:underline"
                    >
                      Open draft
                    </Link>
                    {(s.result.leaks ?? 0) > 0 ? (
                      <span className="rounded-card bg-error/10 px-2 py-0.5 text-error">
                        {s.result.leaks} client detail{s.result.leaks === 1 ? '' : 's'} still in the text — edit before
                        submitting
                      </span>
                    ) : (
                      <span className="text-success">No client details found</span>
                    )}
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
