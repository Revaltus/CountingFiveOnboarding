'use client'

import { useState } from 'react'
import type { LockPayload } from '@/lib/approved-content/api-types'
import type { StoredLock } from '@/lib/approved-content/store'
import type { ArticleLock } from '@/lib/approved-content/types'
import {
  callApi,
  cardCls,
  errorBoxCls,
  outlineCyanBtn,
  plural,
  primaryBtn,
  secondaryBtn,
  sectionTitleCls,
  selectCls,
  successBoxCls,
  warningBoxCls,
} from './shared'

const FACT_KINDS = ['number', 'percent', 'currency', 'date', 'citation', 'source', 'other'] as const
const PASSAGE_KINDS = ['table', 'legal', 'quote', 'other'] as const

const KIND_LABEL: Record<string, string> = {
  number: 'Number',
  percent: 'Percent',
  currency: 'Currency',
  date: 'Date',
  citation: 'Citation',
  source: 'Named source',
  quote: 'Quote',
  table: 'Table',
  legal: 'Legal wording',
  other: 'Other',
}

interface LocksPanelProps {
  articleId: string
  currentVersion: number
  initialLocks: StoredLock[]
  // Editing allowed at all (manager, current version, not retired).
  editable: boolean
  // The body has unsaved edits — locks must wait for a save.
  bodyDirty: boolean
  // Reads the current selection in the body textarea.
  getSelection: () => string
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
}

function toPayload(l: { lockType: 'fact' | 'section'; kind: string; exactText: string; state: 'suggested' | 'confirmed' }): LockPayload {
  return { lockType: l.lockType, kind: l.kind, exactText: l.exactText, state: l.state }
}

function keyOf(l: { lockType: string; exactText: string }): string {
  return `${l.lockType}|${l.exactText}`
}

export default function LocksPanel({
  articleId,
  currentVersion,
  initialLocks,
  editable,
  bodyDirty,
  getSelection,
  onDirtyChange,
  onSaved,
}: LocksPanelProps) {
  const [locks, setLocks] = useState<LockPayload[]>(() => initialLocks.map(toPayload))
  const [dirty, setDirtyState] = useState(false)
  // Re-sync from the server after a refresh, unless the user has unsaved changes.
  const fingerprint = initialLocks.map((l) => `${keyOf(l)}|${l.state}|${l.kind}`).join('\n')
  const [syncedFrom, setSyncedFrom] = useState(fingerprint)
  if (fingerprint !== syncedFrom && !dirty) {
    setSyncedFrom(fingerprint)
    setLocks(initialLocks.map(toPayload))
  }
  const [factKind, setFactKind] = useState<(typeof FACT_KINDS)[number]>('number')
  const [passageKind, setPassageKind] = useState<(typeof PASSAGE_KINDS)[number]>('table')
  const [busy, setBusy] = useState<null | 'save' | 'suggest'>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const disabled = !editable || bodyDirty || busy !== null

  const setDirty = (d: boolean) => {
    setDirtyState(d)
    onDirtyChange(d)
  }

  const update = (next: LockPayload[]) => {
    setLocks(next)
    setDirty(true)
    setNotice(null)
  }

  const addFromSelection = (lockType: 'fact' | 'section') => {
    setError(null)
    const text = getSelection().trim()
    if (!text) {
      setError('Select the exact text in the article first, then choose how to lock it.')
      return
    }
    if (lockType === 'fact' && text.length > 200) {
      setError('A fact lock should be the value itself (a number, date, citation or source). Lock longer text as a passage.')
      return
    }
    if (locks.some((l) => keyOf(l) === keyOf({ lockType, exactText: text }))) {
      setError('That text is already locked.')
      return
    }
    update([...locks, { lockType, kind: lockType === 'fact' ? factKind : passageKind, exactText: text, state: 'confirmed' }])
  }

  const suggest = async () => {
    setBusy('suggest')
    setError(null)
    setNotice(null)
    const res = await callApi<{ version: number; suggestions: ArticleLock[] }>(
      `/api/approved-content/${articleId}/locks/suggest`,
      'POST',
    )
    setBusy(null)
    if (!res.ok || !res.data) {
      setError(res.error ?? 'Could not suggest locks')
      return
    }
    if (res.data.version !== currentVersion) {
      setError('A newer version was saved. Reload the page before changing locks.')
      return
    }
    const have = new Set(locks.map(keyOf))
    const fresh = res.data.suggestions
      .filter((s) => !have.has(keyOf(s)))
      .map((s) => ({ lockType: s.lockType, kind: s.kind, exactText: s.exactText, state: 'suggested' as const }))
    if (!fresh.length) {
      setNotice('No new lock suggestions.')
      return
    }
    update([...locks, ...fresh])
    setNotice(`${plural(fresh.length, 'suggestion')} added. Confirm the ones to keep, then save locks.`)
  }

  const save = async () => {
    setBusy('save')
    setError(null)
    setNotice(null)
    const res = await callApi<{ ok: boolean; count: number }>(`/api/approved-content/${articleId}/locks`, 'PUT', {
      version: currentVersion,
      locks,
    })
    setBusy(null)
    if (!res.ok) {
      setError(res.error ?? 'Could not save the locks')
      return
    }
    setDirty(false)
    setNotice('Locks saved.')
    onSaved()
  }

  const discard = () => {
    setLocks(initialLocks.map(toPayload))
    setDirty(false)
    setError(null)
    setNotice(null)
  }

  const suggestedCount = locks.filter((l) => l.state === 'suggested').length
  const facts = locks.filter((l) => l.lockType === 'fact')
  const passages = locks.filter((l) => l.lockType === 'section')

  const renderRow = (l: LockPayload) => {
    const idx = locks.indexOf(l)
    return (
      <li key={keyOf(l)} className="flex items-start gap-3 py-2">
        <div className="pt-0.5">
          {l.state === 'suggested' ? (
            <label className="flex items-center gap-1.5 text-xs font-heading font-semibold text-warning-strong">
              <input
                type="checkbox"
                checked={false}
                disabled={disabled}
                onChange={() => update(locks.map((x, i) => (i === idx ? { ...x, state: 'confirmed' } : x)))}
                className="accent-brand-cyan"
              />
              Confirm
            </label>
          ) : (
            <span className="inline-flex items-center rounded-badge bg-success/10 px-2 py-0.5 font-heading text-[10.5px] font-semibold uppercase tracking-[0.04em] text-success">
              Locked
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-heading font-semibold uppercase tracking-[0.04em] text-text-muted">
            {l.lockType === 'fact' ? 'Fact' : 'Passage'} · {KIND_LABEL[l.kind] ?? l.kind}
            {l.state === 'suggested' ? ' · suggested' : ''}
          </div>
          <div
            className={`mt-0.5 font-body text-sm text-text-primary break-words ${
              l.lockType === 'section' ? 'whitespace-pre-wrap max-h-32 overflow-y-auto' : ''
            }`}
          >
            {l.exactText}
          </div>
        </div>
        {editable && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => update(locks.filter((_, i) => i !== idx))}
            className="shrink-0 text-xs font-heading font-semibold text-error hover:underline disabled:opacity-50 disabled:no-underline"
          >
            Remove
          </button>
        )}
      </li>
    )
  }

  return (
    <section className={`${cardCls} space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={sectionTitleCls}>Locks</h2>
        {editable && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={outlineCyanBtn} disabled={disabled} onClick={suggest}>
              {busy === 'suggest' ? 'Suggesting…' : 'Suggest locks with AI'}
            </button>
            {suggestedCount > 0 && (
              <button
                type="button"
                className={secondaryBtn}
                disabled={disabled}
                onClick={() => update(locks.map((l) => ({ ...l, state: 'confirmed' })))}
              >
                Confirm all suggested ({suggestedCount})
              </button>
            )}
          </div>
        )}
      </div>
      <p className="font-body text-xs text-text-secondary">
        Confirmed fact locks keep their exact value in every client copy; passages are copied word for word. Suggested locks
        don&apos;t protect anything until you confirm them.
      </p>

      {editable && bodyDirty && (
        <div className={warningBoxCls}>Save the article text first. Locks are tied to the saved version.</div>
      )}

      {editable && (
        <div className="rounded-card border border-border-default bg-surface-subtle p-3 space-y-2">
          <p className="font-body text-xs text-text-secondary">Select text in the article above, then:</p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Fact kind"
              className={selectCls}
              value={factKind}
              disabled={disabled}
              onChange={(e) => setFactKind(e.target.value as (typeof FACT_KINDS)[number])}
            >
              {FACT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
            <button type="button" className={secondaryBtn} disabled={disabled} onClick={() => addFromSelection('fact')}>
              Lock as fact
            </button>
            <span className="mx-1 h-5 w-px bg-border-default" aria-hidden />
            <select
              aria-label="Passage kind"
              className={selectCls}
              value={passageKind}
              disabled={disabled}
              onChange={(e) => setPassageKind(e.target.value as (typeof PASSAGE_KINDS)[number])}
            >
              {PASSAGE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
            <button type="button" className={secondaryBtn} disabled={disabled} onClick={() => addFromSelection('section')}>
              Lock as passage
            </button>
          </div>
        </div>
      )}

      {error && <div className={errorBoxCls}>{error}</div>}
      {notice && <div className={successBoxCls}>{notice}</div>}

      {locks.length === 0 ? (
        <p className="font-body text-sm text-text-muted">No locks on this version yet.</p>
      ) : (
        <div className="space-y-3">
          {facts.length > 0 && (
            <div>
              <h3 className="font-heading text-xs font-semibold text-text-secondary">Facts ({facts.length})</h3>
              <ul className="divide-y divide-border-default">{facts.map(renderRow)}</ul>
            </div>
          )}
          {passages.length > 0 && (
            <div>
              <h3 className="font-heading text-xs font-semibold text-text-secondary">Passages ({passages.length})</h3>
              <ul className="divide-y divide-border-default">{passages.map(renderRow)}</ul>
            </div>
          )}
        </div>
      )}

      {editable && dirty && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-default pt-3">
          <button type="button" className={primaryBtn} disabled={disabled} onClick={save}>
            {busy === 'save' ? 'Saving…' : 'Save locks'}
          </button>
          <button type="button" className={secondaryBtn} disabled={busy !== null} onClick={discard}>
            Discard lock changes
          </button>
          {suggestedCount > 0 && (
            <span className="font-body text-xs text-warning-strong">
              {plural(suggestedCount, 'suggested lock')} still unconfirmed. The article can&apos;t be submitted until each is
              confirmed or removed.
            </span>
          )}
        </div>
      )}
    </section>
  )
}
