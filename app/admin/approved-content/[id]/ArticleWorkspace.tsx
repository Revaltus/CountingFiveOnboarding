'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { ArticleDetail } from '@/lib/approved-content/detail'
import type { StatusAction } from '@/lib/approved-content/api-types'
import { TAG_KINDS, type ArticleStatus, type LeakMatch, type TagKind } from '@/lib/approved-content/types'
import ChangeLog from './ChangeLog'
import CopiesTable from './CopiesTable'
import LocksPanel from './LocksPanel'
import SendPanel from './SendPanel'
import {
  callApi,
  cardCls,
  dangerBtn,
  errorBoxCls,
  formatDate,
  formatDateTime,
  inputCls,
  outlineCyanBtn,
  plural,
  primaryBtn,
  secondaryBtn,
  sectionTitleCls,
  selectCls,
  successBoxCls,
  warningBoxCls,
  type SendClientOption,
} from './shared'

export interface ArticleWorkspaceProps {
  article: ArticleDetail
  viewVersion: number
  canEdit: boolean
  canReview: boolean
  userId: string
  clients: SendClientOption[]
}

interface SaveVersionResponse {
  version: number
  droppedLocks: string[]
  status: ArticleStatus
  leakMatches: LeakMatch[]
}

const STATUS_STYLE: Record<ArticleStatus, string> = {
  draft: 'bg-surface-subtle text-text-secondary',
  in_review: 'bg-warning/10 text-warning-strong',
  approved: 'bg-success/10 text-success',
  retired: 'bg-error/10 text-error',
}

const STATUS_LABEL: Record<ArticleStatus, string> = {
  draft: 'Draft',
  in_review: 'In review',
  approved: 'Approved',
  retired: 'Retired',
}

const SOURCE_LABEL: Record<string, string> = {
  import: 'Imported',
  promoted: 'Promoted from a client post',
  generated: 'Generated',
}

const TAG_KIND_LABEL: Record<TagKind, string> = {
  industry: 'Industry',
  category: 'Category',
  service: 'Service',
  audience: 'Audience',
}

const LEAK_CATEGORY_LABEL: Record<LeakMatch['category'], string> = {
  firm: 'Firm name',
  person: 'Person',
  city: 'City',
  phone: 'Phone',
  email: 'Email',
  domain: 'Website',
}

function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-badge px-2.5 py-1 font-heading text-[10.5px] font-semibold uppercase tracking-[0.04em] ${className}`}
    >
      {children}
    </span>
  )
}

// ---------------------------------------------------------------------------
// Status actions
// ---------------------------------------------------------------------------

interface StatusActionsProps {
  article: ArticleDetail
  canEdit: boolean
  canReview: boolean
  userId: string
  blocked: boolean
  onDone: () => void
}

function StatusActions({ article, canEdit, canReview, userId, blocked, onDone }: StatusActionsProps) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<StatusAction | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async (action: StatusAction) => {
    if (action === 'retire' && !window.confirm('Retire this article? It can no longer be sent to clients. Restoring it later makes it a draft that must be approved again before it can be sent.')) return
    setBusy(action)
    setError(null)
    const res = await callApi<{ ok: boolean; status: ArticleStatus }>(`/api/approved-content/${article.id}/status`, 'POST', {
      action,
      ...(note.trim() ? { note: note.trim() } : {}),
    })
    setBusy(null)
    if (!res.ok) {
      setError(res.error ?? 'Could not change the status')
      return
    }
    setNote('')
    onDone()
  }

  const status = article.status
  const currentVersionRow = article.versions.find((v) => v.version === article.currentVersion)
  const ownVersion = currentVersionRow?.createdBy === userId
  const showSubmit = canEdit && status === 'draft'
  const showReview = canReview && status === 'in_review'
  const showRetire = canEdit && status !== 'retired'
  const showRestore = canEdit && status === 'retired'
  const disabled = busy !== null || blocked

  if (!showSubmit && !showReview && !showRetire && !showRestore) {
    return status === 'in_review' ? (
      <p className="font-body text-xs text-text-secondary">Waiting for a content reviewer to approve or send it back.</p>
    ) : null
  }

  return (
    <div className="space-y-2">
      {showReview && (
        <>
          {ownVersion && (
            <p className="font-body text-xs text-warning-strong">
              You created this version, so another reviewer has to approve it.
            </p>
          )}
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note for the author (optional)"
            rows={2}
            className={inputCls}
            disabled={disabled}
          />
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {showSubmit && (
          <button type="button" className={primaryBtn} disabled={disabled} onClick={() => run('submit')}>
            {busy === 'submit' ? 'Submitting…' : 'Submit for review'}
          </button>
        )}
        {showReview && (
          <>
            <button type="button" className={primaryBtn} disabled={disabled} onClick={() => run('approve')}>
              {busy === 'approve' ? 'Approving…' : `Approve v${article.currentVersion}`}
            </button>
            <button type="button" className={secondaryBtn} disabled={disabled} onClick={() => run('reject')}>
              {busy === 'reject' ? 'Sending back…' : 'Send back'}
            </button>
          </>
        )}
        {showRestore && (
          <button type="button" className={outlineCyanBtn} disabled={disabled} onClick={() => run('restore')}>
            {busy === 'restore' ? 'Restoring…' : 'Restore'}
          </button>
        )}
        {showRetire && (
          <button type="button" className={dangerBtn} disabled={disabled} onClick={() => run('retire')}>
            {busy === 'retire' ? 'Retiring…' : 'Retire'}
          </button>
        )}
      </div>
      {blocked && <p className="font-body text-xs text-text-secondary">Save or discard your edits first.</p>}
      {error && <div className={errorBoxCls}>{error}</div>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Details (byline, summary, fact dates)
// ---------------------------------------------------------------------------

interface DetailsValues {
  authorName: string
  summary: string
  factsAsOf: string
  reviewBy: string
}

function detailsOf(a: ArticleDetail): DetailsValues {
  return {
    authorName: a.authorName ?? '',
    summary: a.summary ?? '',
    factsAsOf: a.factsAsOf ?? '',
    reviewBy: a.reviewBy ?? '',
  }
}

interface DetailsPanelProps {
  article: ArticleDetail
  editable: boolean
  // Byline and summary save a new version, so they follow the text's rules:
  // current version only, not retired, no unsaved text or lock edits.
  versionEditable: boolean
  versionLockedReason: string | null
  onDirtyChange: (dirty: boolean) => void
  onVersionDirtyChange: (dirty: boolean) => void
  onSaved: () => void
}

function DetailsPanel({
  article,
  editable,
  versionEditable,
  versionLockedReason,
  onDirtyChange,
  onVersionDirtyChange,
  onSaved,
}: DetailsPanelProps) {
  const initial = detailsOf(article)
  const fingerprint = JSON.stringify(initial)
  const [values, setValues] = useState<DetailsValues>(initial)
  const [syncedFrom, setSyncedFrom] = useState(fingerprint)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const dirty = JSON.stringify(values) !== syncedFrom
  if (fingerprint !== syncedFrom && !dirty) {
    setSyncedFrom(fingerprint)
    setValues(initial)
  }

  const synced = JSON.parse(syncedFrom) as DetailsValues
  const versionDirty = values.authorName !== synced.authorName || values.summary !== synced.summary
  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => {
    onVersionDirtyChange(versionDirty)
  }, [versionDirty, onVersionDirtyChange])

  const set = (k: keyof DetailsValues, v: string) => {
    setValues((prev) => ({ ...prev, [k]: v }))
    setSaved(false)
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    const res = await callApi<{ ok: boolean }>(`/api/approved-content/${article.id}`, 'PATCH', {
      ...(versionDirty
        ? { baseVersion: article.currentVersion, authorName: values.authorName.trim() || null, summary: values.summary.trim() || null }
        : {}),
      factsAsOf: values.factsAsOf || null,
      reviewBy: values.reviewBy || null,
    })
    setSaving(false)
    if (!res.ok) {
      setError(res.error ?? 'Could not save the details')
      return
    }
    setSyncedFrom(JSON.stringify(values))
    setSaved(true)
    onSaved()
  }

  const labelCls = 'block font-body text-xs text-text-muted mb-1'
  return (
    <section className={`${cardCls} space-y-3`}>
      <h2 className={sectionTitleCls}>Details</h2>
      <label className="block">
        <span className={labelCls}>Author (byline)</span>
        <input
          value={values.authorName}
          onChange={(e) => set('authorName', e.target.value)}
          disabled={!editable || !versionEditable}
          className={inputCls}
          placeholder="e.g. Jane Smith, CPA"
        />
      </label>
      <label className="block">
        <span className={labelCls}>Summary</span>
        <textarea
          value={values.summary}
          onChange={(e) => set('summary', e.target.value)}
          disabled={!editable || !versionEditable}
          rows={3}
          className={inputCls}
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className={labelCls}>Facts as of</span>
          <input
            type="date"
            value={values.factsAsOf}
            onChange={(e) => set('factsAsOf', e.target.value)}
            disabled={!editable}
            className={inputCls}
          />
        </label>
        <label className="block">
          <span className={labelCls}>Review by</span>
          <input
            type="date"
            value={values.reviewBy}
            onChange={(e) => set('reviewBy', e.target.value)}
            disabled={!editable}
            className={inputCls}
          />
        </label>
      </div>
      <p className="font-body text-xs text-text-muted">
        Clients receive the byline and summary, so changing either saves a new version that goes back to review (clients keep
        the approved version&apos;s until then). The dates are internal and save in place.
      </p>
      {editable && !versionEditable && versionLockedReason && (
        <p className="font-body text-xs text-warning-strong">{versionLockedReason}</p>
      )}
      {error && <div className={errorBoxCls}>{error}</div>}
      {editable && (dirty || saved) && (
        <div className="flex items-center gap-2">
          {dirty && (
            <>
              <button type="button" className={primaryBtn} disabled={saving} onClick={save}>
                {saving ? 'Saving…' : 'Save details'}
              </button>
              <button
                type="button"
                className={secondaryBtn}
                disabled={saving}
                onClick={() => {
                  setValues(JSON.parse(syncedFrom) as DetailsValues)
                  setError(null)
                }}
              >
                Discard
              </button>
            </>
          )}
          {!dirty && saved && <span className="font-body text-xs text-success">Details saved.</span>}
        </div>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

interface TagsPanelProps {
  articleId: string
  tags: ArticleDetail['tags']
  editable: boolean
  onSaved: () => void
}

function TagsPanel({ articleId, tags: initialTags, editable, onSaved }: TagsPanelProps) {
  const [tags, setTags] = useState(initialTags)
  const fingerprint = JSON.stringify(initialTags)
  const [syncedFrom, setSyncedFrom] = useState(fingerprint)
  const [kind, setKind] = useState<TagKind>('industry')
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (fingerprint !== syncedFrom && !saving) {
    setSyncedFrom(fingerprint)
    setTags(initialTags)
  }

  const persist = async (next: ArticleDetail['tags']) => {
    const prev = tags
    setTags(next)
    setSaving(true)
    setError(null)
    const res = await callApi<{ ok: boolean }>(`/api/approved-content/${articleId}/tags`, 'PUT', { tags: next })
    setSaving(false)
    if (!res.ok) {
      setTags(prev)
      setError(res.error ?? 'Could not save the tags')
      return false
    }
    onSaved()
    return true
  }

  const add = async () => {
    const v = value.trim()
    if (!v) return
    if (tags.some((t) => t.kind === kind && t.value.toLowerCase() === v.toLowerCase())) {
      setError('That tag is already on the article.')
      return
    }
    if (await persist([...tags, { kind, value: v }])) setValue('')
  }

  return (
    <section className={`${cardCls} space-y-3`}>
      <h2 className={sectionTitleCls}>Tags</h2>
      {tags.length === 0 && <p className="font-body text-sm text-text-muted">No tags yet.</p>}
      {TAG_KINDS.map((k) => {
        const group = tags.filter((t) => t.kind === k)
        if (!group.length) return null
        return (
          <div key={k}>
            <div className="mb-1 font-heading text-[11px] font-semibold uppercase tracking-[0.04em] text-text-muted">{TAG_KIND_LABEL[k]}</div>
            <div className="flex flex-wrap gap-1.5">
              {group.map((t) => (
                <span
                  key={`${t.kind}|${t.value}`}
                  className="inline-flex items-center gap-1 rounded-badge bg-brand-navy/10 px-2.5 py-0.5 font-heading text-xs font-semibold text-brand-navy"
                >
                  {t.value}
                  {editable && (
                    <button
                      type="button"
                      aria-label={`Remove ${t.value}`}
                      disabled={saving}
                      onClick={() => persist(tags.filter((x) => !(x.kind === t.kind && x.value === t.value)))}
                      className="text-text-secondary hover:text-error disabled:opacity-50"
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        )
      })}
      {editable && (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-border-default pt-3"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <select aria-label="Tag kind" className={selectCls} value={kind} onChange={(e) => setKind(e.target.value as TagKind)}>
            {TAG_KINDS.map((k) => (
              <option key={k} value={k}>
                {TAG_KIND_LABEL[k]}
              </option>
            ))}
          </select>
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Add a tag"
            aria-label="Tag value"
            maxLength={80}
            className={`${inputCls} min-w-0 flex-1`}
          />
          <button type="submit" className={secondaryBtn} disabled={saving || !value.trim()}>
            Add
          </button>
        </form>
      )}
      {error && <div className={errorBoxCls}>{error}</div>}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

export default function ArticleWorkspace({ article, viewVersion, canEdit, canReview, userId, clients }: ArticleWorkspaceProps) {
  const router = useRouter()
  const isCurrent = viewVersion === article.currentVersion
  const viewedRow = article.versions.find((v) => v.version === viewVersion)
  const viewedTitle = isCurrent ? article.title : viewedRow?.title ?? article.title
  const retired = article.status === 'retired'
  const textEditable = canEdit && isCurrent && !retired

  // Text editor state, re-synced when a new version arrives from the server.
  const [title, setTitle] = useState(viewedTitle)
  const [body, setBody] = useState(article.body)
  const [syncedVersion, setSyncedVersion] = useState(article.currentVersion)
  if (isCurrent && article.currentVersion !== syncedVersion) {
    setSyncedVersion(article.currentVersion)
    setTitle(article.title)
    setBody(article.body)
  }
  const textDirty = isCurrent && (title !== article.title || body !== article.body)

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<{ message: string; conflict: boolean } | null>(null)
  const [saveResult, setSaveResult] = useState<SaveVersionResponse | null>(null)
  const [locksDirty, setLocksDirty] = useState(false)
  const [detailsDirty, setDetailsDirty] = useState(false)
  const [detailsVersionDirty, setDetailsVersionDirty] = useState(false)

  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const anyDirty = textDirty || locksDirty || detailsDirty

  useEffect(() => {
    if (!anyDirty) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [anyDirty])

  const refresh = useCallback(() => router.refresh(), [router])

  const getSelection = useCallback(() => {
    const el = bodyRef.current
    if (!el) return ''
    return el.value.slice(el.selectionStart, el.selectionEnd)
  }, [])

  const saveText = async () => {
    setSaving(true)
    setSaveError(null)
    setSaveResult(null)
    const res = await callApi<SaveVersionResponse>(`/api/approved-content/${article.id}/versions`, 'POST', {
      baseVersion: article.currentVersion,
      title,
      body,
    })
    setSaving(false)
    if (!res.ok || !res.data) {
      setSaveError({ message: res.error ?? 'Could not save the new version', conflict: res.status === 409 })
      return
    }
    setSaveResult(res.data)
    refresh()
  }

  const reloadLatest = () => {
    setTitle(article.title)
    setBody(article.body)
    setSaveError(null)
    refresh()
  }

  const leakMatches = article.leakMatches
  const industryTags = article.tags.filter((t) => t.kind === 'industry').map((t) => t.value)
  const alreadySent = new Set(article.copies.filter((c) => c.version === article.approvedVersion).map((c) => c.sessionId))
  const canSend = canEdit && article.approvedVersion !== null && !retired

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8">
      {/* Header */}
      <div className="space-y-2">
        <Link href="/admin/approved-content" className="font-heading text-xs font-semibold text-brand-cyan-dark hover:underline">
          ← Approved content
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-heading text-2xl font-bold text-brand-navy">{viewedTitle}</h1>
          <Badge className={STATUS_STYLE[article.status]}>{STATUS_LABEL[article.status]}</Badge>
          {article.needsReview && <Badge className="bg-warning/10 text-warning-strong">Needs review</Badge>}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 font-body text-sm text-text-secondary">
          <span>
            Current v{article.currentVersion}
            {article.approvedVersion !== null && ` · approved v${article.approvedVersion}`}
          </span>
          {article.authorName && <span>By {article.authorName}</span>}
          <span>{SOURCE_LABEL[article.source] ?? article.source}</span>
          {article.factsAsOf && <span>Facts as of {formatDate(article.factsAsOf)}</span>}
          {article.reviewBy && (
            <span className={article.needsReview ? 'text-warning-strong' : undefined}>Review by {formatDate(article.reviewBy)}</span>
          )}
        </div>
        {!isCurrent && (
          <div className={warningBoxCls}>
            You&apos;re viewing an older version, v{viewVersion}
            {viewedRow ? ` (saved ${formatDateTime(viewedRow.createdAt)})` : ''}. It can&apos;t be edited.{' '}
            <Link href={`/admin/approved-content/${article.id}`} className="font-heading font-semibold underline">
              Back to the current version (v{article.currentVersion})
            </Link>
          </div>
        )}
        {article.approvedVersion !== null && article.approvedVersion !== article.currentVersion && isCurrent && !retired && (
          <p className="font-body text-xs text-text-secondary">
            Clients still receive approved v{article.approvedVersion} until v{article.currentVersion} is approved.
          </p>
        )}
      </div>

      {/* Leaks */}
      {leakMatches.length > 0 && (
        <section className="rounded-xl border border-error/40 bg-error/5 p-5 space-y-3">
          <h2 className="font-heading text-sm font-semibold text-error">
            {plural(leakMatches.length, 'client detail')} still in the text
          </h2>
          <p className="font-body text-sm text-text-primary">
            This article came from a client&apos;s post and still names that client. It can&apos;t be submitted for review until
            each of these is edited out and the text is saved.
          </p>
          <ul className="space-y-2">
            {leakMatches.map((m, i) => (
              <li key={`${m.term}-${i}`} className="rounded-card bg-surface-card px-3 py-2 border border-border-default">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-heading text-sm font-semibold text-error">{m.term}</span>
                  <Badge className="bg-error/10 text-error">{LEAK_CATEGORY_LABEL[m.category] ?? m.category}</Badge>
                </div>
                {m.excerpt && <p className="mt-1 font-body text-xs text-text-secondary break-words">“{m.excerpt}”</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* Main column */}
        <div className="space-y-6 min-w-0">
          <section className={`${cardCls} space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={sectionTitleCls}>Article text {isCurrent ? `(v${article.currentVersion})` : `(v${viewVersion})`}</h2>
              {textDirty && <span className="font-body text-xs text-warning-strong">Unsaved changes</span>}
            </div>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={!textEditable}
              aria-label="Title"
              className={`${inputCls} font-heading font-semibold`}
            />
            <textarea
              ref={bodyRef}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              readOnly={!textEditable}
              aria-label="Article body (markdown)"
              rows={28}
              className={`${inputCls} leading-relaxed ${textEditable ? '' : 'bg-surface-subtle text-text-secondary'}`}
            />
            {textEditable && (
              <p className="font-body text-xs text-text-muted">
                Saving creates v{article.currentVersion + 1}.
                {article.status === 'approved' || article.status === 'in_review'
                  ? ' A text change sends the article back to draft for review.'
                  : ''}{' '}
                Locks whose text no longer appears are dropped and must be added again.
              </p>
            )}
            {saveError && (
              <div className={`${errorBoxCls} flex flex-wrap items-center gap-2`}>
                <span>{saveError.message}</span>
                {saveError.conflict && (
                  <button type="button" className={secondaryBtn} onClick={reloadLatest}>
                    Reload
                  </button>
                )}
              </div>
            )}
            {saveResult && (
              <div className="space-y-2">
                <div className={successBoxCls}>
                  Saved as v{saveResult.version}. Status: {STATUS_LABEL[saveResult.status]}.
                  {saveResult.leakMatches.length > 0 &&
                    ` ${plural(saveResult.leakMatches.length, 'client detail')} still in the text.`}
                </div>
                {saveResult.droppedLocks.length > 0 && (
                  <div className={warningBoxCls}>
                    <div className="font-heading font-semibold">
                      {plural(saveResult.droppedLocks.length, 'lock')} dropped because the text no longer appears. Add them again
                      if they still apply:
                    </div>
                    <ul className="mt-1 list-disc pl-5">
                      {saveResult.droppedLocks.map((l, i) => (
                        <li key={i} className="break-words">
                          {l.length > 160 ? `${l.slice(0, 160)}…` : l}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {textEditable && (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primaryBtn} disabled={!textDirty || saving || locksDirty || detailsVersionDirty} onClick={saveText}>
                  {saving ? 'Saving…' : 'Save new version'}
                </button>
                {textDirty && (
                  <button
                    type="button"
                    className={secondaryBtn}
                    disabled={saving}
                    onClick={() => {
                      setTitle(article.title)
                      setBody(article.body)
                      setSaveError(null)
                    }}
                  >
                    Discard edits
                  </button>
                )}
                {locksDirty && textDirty && (
                  <span className="self-center font-body text-xs text-warning-strong">Save or discard the lock changes first.</span>
                )}
                {detailsVersionDirty && textDirty && !locksDirty && (
                  <span className="self-center font-body text-xs text-warning-strong">Save or discard the byline / summary change first.</span>
                )}
              </div>
            )}
          </section>

          <LocksPanel
            key={viewVersion === article.currentVersion ? `current:${article.currentVersion}` : `v${viewVersion}`}
            articleId={article.id}
            currentVersion={article.currentVersion}
            initialLocks={article.locks}
            editable={textEditable}
            bodyDirty={textDirty}
            getSelection={getSelection}
            onDirtyChange={setLocksDirty}
            onSaved={refresh}
          />

          {canSend && article.approvedVersion !== null && (
            <SendPanel
              articleId={article.id}
              approvedVersion={article.approvedVersion}
              authorName={article.approvedAuthorName}
              industryTags={industryTags}
              clients={clients}
              alreadySent={alreadySent}
              onSent={refresh}
            />
          )}

          <CopiesTable copies={article.copies} approvedVersion={article.approvedVersion} />
        </div>

        {/* Side column */}
        <div className="space-y-6 min-w-0">
          <section className={`${cardCls} space-y-3`}>
            <h2 className={sectionTitleCls}>Review</h2>
            <StatusActions
              article={article}
              canEdit={canEdit}
              canReview={canReview}
              userId={userId}
              blocked={anyDirty}
              onDone={refresh}
            />
          </section>

          <DetailsPanel
            article={article}
            editable={canEdit}
            versionEditable={textEditable && !textDirty && !locksDirty}
            versionLockedReason={
              retired
                ? 'Restore the article to change its byline or summary.'
                : !isCurrent
                  ? 'You are viewing an older version. Open the current one to change the byline or summary.'
                  : textDirty || locksDirty
                    ? 'Save or discard the text and lock edits first.'
                    : null
            }
            onDirtyChange={setDetailsDirty}
            onVersionDirtyChange={setDetailsVersionDirty}
            onSaved={refresh}
          />

          <TagsPanel articleId={article.id} tags={article.tags} editable={canEdit} onSaved={refresh} />

          <section className={`${cardCls} space-y-2`}>
            <h2 className={sectionTitleCls}>Versions</h2>
            <ul className="divide-y divide-border-default">
              {article.versions.map((v) => {
                const active = v.version === viewVersion
                return (
                  <li key={v.version} className="py-2">
                    <div className="flex items-baseline gap-2">
                      {active ? (
                        <span className="font-heading text-sm font-semibold text-brand-navy">v{v.version}</span>
                      ) : (
                        <Link
                          href={
                            v.version === article.currentVersion
                              ? `/admin/approved-content/${article.id}`
                              : `/admin/approved-content/${article.id}?version=${v.version}`
                          }
                          className="font-heading text-sm font-semibold text-brand-cyan-dark hover:underline"
                        >
                          v{v.version}
                        </Link>
                      )}
                      {v.version === article.approvedVersion && <Badge className="bg-success/10 text-success">Approved</Badge>}
                      {v.version === article.currentVersion && <Badge className="bg-surface-subtle text-text-secondary">Current</Badge>}
                    </div>
                    <div className="font-body text-xs text-text-primary truncate">{v.title}</div>
                    <div className="font-body text-xs text-text-muted">
                      {v.createdByName ?? 'Unknown'} · {formatDateTime(v.createdAt)}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        </div>
      </div>

      <ChangeLog events={article.events} copies={article.copies} />
    </div>
  )
}
