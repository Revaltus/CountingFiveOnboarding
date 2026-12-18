'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import type {
  ImportArticleRequest,
  SuggestDetailsRequest,
  SuggestDetailsResponse,
} from '@/lib/approved-content/api-types'

type Mode = 'paste' | 'docx'

interface DocxResponse {
  title: string | null
  body: string
  warnings: string[]
}

interface ImportResponse {
  id: string
  suggestedLocks: number
}

const MIN_BODY = 200
const INPUT =
  'w-full border border-border-default rounded-card px-3 py-2 text-sm font-body text-text-primary focus:outline-none focus:border-brand-cyan'
const LABEL = 'block font-heading text-xs font-semibold text-text-secondary mb-1'

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown }
    return typeof data.error === 'string' && data.error ? data.error : fallback
  } catch {
    return fallback
  }
}

function tabClass(active: boolean): string {
  return `rounded-pill border font-heading font-semibold text-xs px-3.5 py-1.5 transition-all ${
    active
      ? 'border-brand-cyan bg-brand-cyan/10 text-brand-cyan-dark'
      : 'border-border-default text-text-secondary hover:bg-surface-subtle'
  }`
}

export default function ImportForm({ defaultFactsAsOf }: { defaultFactsAsOf: string }) {
  const router = useRouter()
  const [mode, setMode] = useState<Mode>('paste')
  const [title, setTitle] = useState('')
  const [authorName, setAuthorName] = useState('')
  const [summary, setSummary] = useState('')
  const [factsAsOf, setFactsAsOf] = useState(defaultFactsAsOf)
  const [reviewBy, setReviewBy] = useState('')
  const [body, setBody] = useState('')

  const [file, setFile] = useState<File | null>(null)
  const [converting, setConverting] = useState(false)
  const [docxWarnings, setDocxWarnings] = useState<string[]>([])
  const [docxLoaded, setDocxLoaded] = useState<string | null>(null)

  const [suggesting, setSuggesting] = useState(false)
  const [suggestNote, setSuggestNote] = useState<string | null>(null)

  const [saving, setSaving] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState<string | null>(null)

  // Ask the AI for a summary (and a title when there is none). Only fills
  // fields that are still empty unless `overwrite`, so it never replaces what
  // the operator typed.
  async function suggest(input: SuggestDetailsRequest, overwrite: boolean) {
    if (input.body.trim().length < MIN_BODY) {
      setSuggestNote('Add the article text first.')
      return
    }
    setSuggestNote(null)
    setSuggesting(true)
    try {
      const res = await fetch('/api/approved-content/suggest-details', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
      if (!res.ok) {
        setSuggestNote(await errorText(res, 'Could not suggest a summary. Write one or try again.'))
        return
      }
      const data = (await res.json()) as SuggestDetailsResponse
      if (data.title) setTitle((prev) => (prev.trim() ? prev : data.title))
      if (data.summary) setSummary((prev) => (overwrite || !prev.trim() ? data.summary : prev))
    } catch {
      setSuggestNote('Could not suggest a summary. Write one or try again.')
    } finally {
      setSuggesting(false)
    }
  }

  useEffect(() => {
    if (!saving) return
    const started = Date.now()
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(t)
  }, [saving])

  async function convertDocx() {
    if (!file) return
    setError(null)
    setConverting(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const res = await fetch('/api/approved-content/import-docx', { method: 'POST', body: form })
      if (!res.ok) {
        setError(await errorText(res, 'Could not read that Word document'))
        return
      }
      const data = (await res.json()) as DocxResponse
      const docTitle = title.trim() || data.title?.trim() || ''
      if (docTitle) setTitle(docTitle)
      setBody(data.body)
      setDocxWarnings(Array.isArray(data.warnings) ? data.warnings : [])
      setDocxLoaded(file.name)
      // Fill the summary (and the title, when the document had none) right away.
      void suggest({ title: docTitle, body: data.body }, false)
    } catch {
      setError('Could not upload the file. Check your connection and try again.')
    } finally {
      setConverting(false)
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!title.trim()) return setError('A title is required')
    if (body.trim().length < MIN_BODY) return setError('The article text is too short to import')
    if (factsAsOf && reviewBy && reviewBy < factsAsOf) {
      return setError('"Review by" must be on or after "Facts as of"')
    }
    const payload: ImportArticleRequest = {
      title: title.trim(),
      body,
      authorName: authorName.trim() || null,
      summary: summary.trim() || null,
      factsAsOf: factsAsOf || null,
      reviewBy: reviewBy || null,
    }
    setElapsed(0)
    setSaving(true)
    try {
      const res = await fetch('/api/approved-content', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        setError(await errorText(res, 'Could not import the article'))
        setSaving(false)
        return
      }
      const data = (await res.json()) as ImportResponse
      router.push(`/admin/approved-content/${data.id}`)
    } catch {
      setError('The import did not finish. Check Approved content before trying again, it may have saved.')
      setSaving(false)
    }
  }

  const busy = saving || converting
  const bodyChars = body.trim().length

  return (
    <form onSubmit={submit} className="space-y-5">
      {error && <p className="text-sm text-error bg-error/10 px-3 py-2 rounded-card">{error}</p>}

      <div className="bg-surface-card border border-border-default rounded-xl p-5 shadow-subtle space-y-4">
        <div className="flex gap-2" role="tablist" aria-label="Import method">
          <button type="button" role="tab" aria-selected={mode === 'paste'} className={tabClass(mode === 'paste')} onClick={() => setMode('paste')} disabled={busy}>
            Paste text
          </button>
          <button type="button" role="tab" aria-selected={mode === 'docx'} className={tabClass(mode === 'docx')} onClick={() => setMode('docx')} disabled={busy}>
            Upload .docx
          </button>
        </div>

        {mode === 'docx' && (
          <div className="rounded-card border border-dashed border-border-strong p-4 space-y-3">
            <p className="font-body text-sm text-text-secondary">
              Choose a Word document (.docx, under 10 MB). Its text is converted to markdown and placed in the article
              body below for you to check. A leading heading (or bold first line) becomes the title, and the AI suggests a summary. The file itself is not kept.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="file"
                accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null)
                  setDocxLoaded(null)
                  setDocxWarnings([])
                }}
                disabled={busy}
                className="font-body text-sm text-text-secondary file:mr-3 file:rounded-pill file:border file:border-border-default file:bg-surface-card file:px-3 file:py-1 file:font-heading file:text-xs file:font-semibold file:text-text-secondary"
              />
              <button
                type="button"
                onClick={convertDocx}
                disabled={!file || busy}
                className="rounded-pill bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 shadow-cyan-base transition-all hover:bg-brand-cyan-dark disabled:bg-border-strong disabled:shadow-none disabled:cursor-not-allowed"
              >
                {converting ? 'Reading document…' : 'Read document'}
              </button>
            </div>
            {docxLoaded && (
              <p className="font-body text-sm text-success">
                Loaded &ldquo;{docxLoaded}&rdquo;. Check the title and body below.
              </p>
            )}
            {docxWarnings.length > 0 && (
              <div className="rounded-card bg-warning/10 border border-warning/40 px-3 py-2">
                <p className="font-heading text-xs font-semibold text-warning-strong">
                  Some formatting may not have come through:
                </p>
                <ul className="mt-1 list-disc pl-5 font-body text-xs text-warning-strong space-y-0.5">
                  {docxWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div>
          <label htmlFor="ac-title" className={LABEL}>
            Title
          </label>
          <input id="ac-title" className={INPUT} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} disabled={saving} required />
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="ac-author" className={LABEL}>
              Author (byline)
            </label>
            <input
              id="ac-author"
              className={INPUT}
              value={authorName}
              onChange={(e) => setAuthorName(e.target.value)}
              maxLength={200}
              placeholder="The expert who wrote it"
              disabled={saving}
            />
            <p className="mt-1 font-body text-xs text-text-muted">Recorded separately from you as the importer.</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ac-facts" className={LABEL}>
                Facts as of
              </label>
              <input id="ac-facts" type="date" className={INPUT} value={factsAsOf} onChange={(e) => setFactsAsOf(e.target.value)} disabled={saving} />
            </div>
            <div>
              <label htmlFor="ac-review" className={LABEL}>
                Review by
              </label>
              <input id="ac-review" type="date" className={INPUT} value={reviewBy} onChange={(e) => setReviewBy(e.target.value)} disabled={saving} />
            </div>
            <p className="col-span-2 -mt-1 font-body text-xs text-text-muted">
              After the review date the article shows under &ldquo;Needs review&rdquo;.
            </p>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between gap-3 mb-1">
            <label htmlFor="ac-summary" className={`${LABEL} mb-0`}>
              Summary <span className="font-normal text-text-muted">(optional)</span>
            </label>
            <button
              type="button"
              className="font-heading text-xs font-semibold text-brand-cyan-dark hover:underline disabled:text-text-muted disabled:no-underline"
              onClick={() => void suggest({ title, body }, true)}
              disabled={busy || suggesting || bodyChars < MIN_BODY}
            >
              {suggesting ? 'Suggesting…' : summary.trim() ? 'Suggest again' : 'Suggest with AI'}
            </button>
          </div>
          <textarea
            id="ac-summary"
            className={`${INPUT} min-h-[64px]`}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            maxLength={600}
            placeholder={suggesting ? 'Writing a summary…' : 'One or two sentences on what the article covers'}
            disabled={saving}
          />
          {suggestNote && <p className="mt-1 font-body text-xs text-warning-strong">{suggestNote}</p>}
        </div>

        <div>
          <label htmlFor="ac-body" className={LABEL}>
            Article body (markdown)
          </label>
          <textarea
            id="ac-body"
            className={`${INPUT} min-h-[360px] font-mono text-[13px] leading-relaxed`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={mode === 'docx' ? 'Read a document above, or paste text here' : 'Paste the article here'}
            disabled={saving}
          />
          <p className={`mt-1 font-body text-xs ${bodyChars > 0 && bodyChars < MIN_BODY ? 'text-warning-strong' : 'text-text-muted'}`}>
            {bodyChars.toLocaleString()} characters{bodyChars > 0 && bodyChars < MIN_BODY ? ` (at least ${MIN_BODY} needed)` : ''}
          </p>
        </div>
      </div>

      {saving && (
        <div className="rounded-card border border-brand-cyan/40 bg-brand-cyan/5 px-4 py-3" role="status" aria-live="polite">
          <p className="font-heading text-sm font-semibold text-brand-navy">
            Saving the draft and finding facts to lock… {elapsed}s
          </p>
          <p className="font-body text-xs text-text-secondary mt-0.5">
            The AI reads the article for figures, dates, percentages and citations. This can take up to 90 seconds.
            Keep this page open.
          </p>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-badge bg-surface-subtle">
            <div className="h-full w-1/3 animate-pulse rounded-badge bg-brand-cyan" />
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={busy || suggesting || !title.trim() || bodyChars < MIN_BODY}
          className="rounded-pill bg-brand-cyan text-text-inverse font-heading font-semibold text-sm px-5 py-2 shadow-cyan-base transition-all hover:-translate-y-px hover:bg-brand-cyan-dark hover:shadow-cyan-glow disabled:bg-border-strong disabled:shadow-none disabled:translate-y-0 disabled:cursor-not-allowed"
        >
          {saving ? 'Importing…' : 'Import as draft'}
        </button>
        <span className="font-body text-xs text-text-muted">Nothing is sent to clients until the article is approved.</span>
      </div>
    </form>
  )
}
