'use client'

import { useMemo, useState } from 'react'
import type { PostDatesGetResponse, PostDatesRequest, PostDatesPostResponse } from '@/app/api/edit/[id]/post-dates/route'
import { formatPostDate } from './post-date-field'
import {
  blockedPaths,
  blocksFutureDates,
  parseEvery,
  everyNDaysFor,
  previewDates,
  sortForSpread,
  scheduledBadgeLabel,
  type DatesMode,
  type SpreadUnit,
} from './post-dates-dialog-logic'

const inputClass =
  'rounded border border-border-default px-2 py-1 text-sm font-body focus:border-brand-cyan focus:outline-none disabled:opacity-50'

export default function PostDatesDialog({
  sessionId,
  data,
  onClose,
  dirtyPaths,
  onApplied,
}: {
  sessionId: string
  data: PostDatesGetResponse
  onClose: () => void
  // Posts with unsaved edits in the editor: shown, but not selectable.
  dirtyPaths: ReadonlySet<string>
  onApplied: (updatedPaths: string[]) => void
}) {
  const { posts, templateSupportsScheduling, today } = data
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [mode, setMode] = useState<DatesMode>('spread')
  const [start, setStart] = useState('')
  const [every, setEvery] = useState('1')
  const [unit, setUnit] = useState<SpreadUnit>('weeks')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Selected posts, oldest current date first (spread gives the oldest post the earliest date).
  const chosen = useMemo(
    () => sortForSpread(posts.filter((p) => selected.has(p.path) && !dirtyPaths.has(p.path))),
    [posts, selected, dirtyPaths]
  )
  const preview = useMemo(
    () => previewDates({ mode, start, every: parseEvery(every), unit }, chosen.length),
    [mode, start, every, unit, chosen.length]
  )
  const newDateByPath = new Map(chosen.map((p, i) => [p.path, preview[i]]))
  const futureBlocked = blocksFutureDates(preview, today, templateSupportsScheduling)
  const stepOk = mode === 'set' || everyNDaysFor(parseEvery(every), unit) !== null
  const canSubmit =
    !busy && chosen.length > 0 && preview.length === chosen.length && stepOk && !futureBlocked

  const selectable = posts.filter((p) => !dirtyPaths.has(p.path))
  const allSelected = selectable.length > 0 && chosen.length === selectable.length
  const toggle = (path: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  const submit = async () => {
    if (blockedPaths(chosen.map((p) => p.path), dirtyPaths).length > 0) return
    setBusy(true)
    setError(null)
    try {
      const body: PostDatesRequest = {
        paths: chosen.map((p) => p.path),
        mode,
        start,
        ...(mode === 'spread' ? { everyNDays: everyNDaysFor(parseEvery(every), unit) ?? 1 } : {}),
      }
      const res = await fetch(`/api/edit/${sessionId}/post-dates`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = (await res.json().catch(() => ({}))) as Partial<PostDatesPostResponse> & { error?: string }
      if (!res.ok) {
        setError(json.error ?? `Could not change dates (${res.status})`)
        return
      }
      onApplied((json.updated ?? []).map((u) => u.path))
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change dates')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-brand-navy/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Change post dates"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-border-default bg-surface-card p-6 shadow-elevated">
        <h2 className="font-heading text-lg font-semibold text-brand-navy">Change post dates</h2>
        <p className="mt-1 font-body text-xs text-text-muted">
          Pick posts, then set one date or spread them out oldest post first. Changes go to the draft;
          publish to make them live.
        </p>

        <div className="mt-4 min-h-0 flex-1 overflow-y-auto rounded-lg border border-border-default">
          <label className="flex items-center gap-2 border-b border-border-default bg-surface-subtle px-3 py-2 font-heading text-xs font-semibold text-text-secondary">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((p) => p.path)))}
            />
            Select all ({selectable.length})
            <span className="ml-auto w-28 text-right">New date</span>
          </label>
          {posts.length === 0 && (
            <p className="px-3 py-3 font-body text-xs text-text-muted">No posts yet.</p>
          )}
          <ul>
            {posts.map((p) => {
              const next = newDateByPath.get(p.path)
              return (
                <li key={p.path} className="border-b border-border-default last:border-b-0">
                  <label className="flex items-center gap-2 px-3 py-2 font-body text-xs text-text-primary">
                    <input
                      type="checkbox"
                      checked={selected.has(p.path) && !dirtyPaths.has(p.path)}
                      disabled={dirtyPaths.has(p.path)}
                      onChange={() => toggle(p.path)}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {p.title}
                      {dirtyPaths.has(p.path) && (
                        <span className="block font-normal text-warning">Unsaved edits — save or discard first</span>
                      )}
                    </span>
                    <span className="shrink-0 text-text-muted">
                      {p.date && /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? formatPostDate(p.date) : 'No date'}
                    </span>
                    {p.scheduled && (
                      <span className="shrink-0 rounded-full border border-info/40 bg-info/10 px-2 py-0.5 font-heading text-[10px] font-semibold text-info">
                        {scheduledBadgeLabel(p.date, today)}
                      </span>
                    )}
                    <span className="w-28 shrink-0 text-right font-semibold text-brand-navy">
                      {next ? formatPostDate(next) : ''}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        </div>

        <fieldset className="mt-4 space-y-2 font-body text-sm text-text-primary">
          <legend className="sr-only">Date mode</legend>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              <input type="radio" name="dates-mode" checked={mode === 'set'} onChange={() => setMode('set')} />
              Set all to
            </label>
            {mode === 'set' && (
              <input
                type="date"
                aria-label="Date for all selected posts"
                value={start}
                max={templateSupportsScheduling ? undefined : today}
                onChange={(e) => setStart(e.target.value)}
                className={inputClass}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              <input type="radio" name="dates-mode" checked={mode === 'spread'} onChange={() => setMode('spread')} />
              Spread out
            </label>
            {mode === 'spread' && (
              <>
                <span className="text-xs text-text-secondary">starting</span>
                <input
                  type="date"
                  aria-label="First post date"
                  value={start}
                max={templateSupportsScheduling ? undefined : today}
                  onChange={(e) => setStart(e.target.value)}
                  className={inputClass}
                />
                <span className="text-xs text-text-secondary">every</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Spacing"
                  value={every}
                  onChange={(e) => setEvery(e.target.value)}
                  className={`${inputClass} w-16`}
                />
                <select
                  aria-label="Spacing unit"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as SpreadUnit)}
                  className={inputClass}
                >
                  <option value="days">days</option>
                  <option value="weeks">weeks</option>
                </select>
              </>
            )}
          </div>
          {!templateSupportsScheduling && (
            <p className="font-body text-xs text-text-secondary">
              Future dates need site template 2026.09.17 or later.
            </p>
          )}
        </fieldset>

        {error && (
          <p role="alert" className="mt-3 rounded-md border border-error/40 bg-error/10 px-3 py-2 font-body text-xs text-error">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-pill border border-brand-navy px-4 py-1.5 font-heading text-xs font-semibold text-brand-navy transition-colors hover:bg-brand-navy/5 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!canSubmit}
            className="rounded-pill bg-brand-cyan px-4 py-1.5 font-heading text-xs font-semibold text-text-inverse transition-all hover:bg-brand-cyan-dark disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? 'Applying…' : `Apply to ${chosen.length} post${chosen.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  )
}
