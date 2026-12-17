'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { callApi, cardCls, errorBoxCls, plural, primaryBtn, secondaryBtn, sectionTitleCls, successBoxCls, inputCls, type SendClientOption } from './shared'

interface SendPanelProps {
  articleId: string
  approvedVersion: number
  authorName: string | null
  industryTags: string[]
  clients: SendClientOption[]
  // Clients that already have a copy of the approved version.
  alreadySent: Set<string>
  onSent: () => void
}

interface SendResponse {
  batchId: string
  created: number
  skipped: number
}

const MAX_CLIENTS = 50

// A client is suggested when one of its active niches and one of the
// article's industry tags contain each other (case-insensitive).
function matchesIndustry(niches: string[], tags: string[]): boolean {
  if (!tags.length) return false
  return niches.some((n) => {
    const a = n.toLowerCase()
    return tags.some((t) => {
      const b = t.toLowerCase()
      return a.includes(b) || b.includes(a)
    })
  })
}

export default function SendPanel({ articleId, approvedVersion, authorName, industryTags, clients, alreadySent, onSent }: SendPanelProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [attribution, setAttribution] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<SendResponse | null>(null)

  const suggested = useMemo(
    () => new Set(clients.filter((c) => matchesIndustry(c.niches, industryTags)).map((c) => c.id)),
    [clients, industryTags],
  )

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = q
      ? clients.filter((c) => (c.firmName ?? '').toLowerCase().includes(q) || c.websiteUrl.toLowerCase().includes(q))
      : clients
    // Suggested clients first, keeping the alphabetical order within each group.
    return [...list].sort((a, b) => Number(suggested.has(b.id)) - Number(suggested.has(a.id)))
  }, [clients, search, suggested])

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const send = async () => {
    setSending(true)
    setError(null)
    const res = await callApi<SendResponse>(`/api/approved-content/${articleId}/send`, 'POST', {
      sessionIds: [...selected],
      attribution: attribution && !!authorName,
    })
    setSending(false)
    if (!res.ok || !res.data) {
      setError(res.error ?? 'Could not send the article')
      return
    }
    setResult(res.data)
    setSelected(new Set())
    setOpen(false)
    onSent()
  }

  return (
    <section className={`${cardCls} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={sectionTitleCls}>Send to clients</h2>
        {!open && (
          <button
            type="button"
            className={primaryBtn}
            onClick={() => {
              setOpen(true)
              setResult(null)
            }}
          >
            Choose clients…
          </button>
        )}
      </div>

      {result && (
        <div className={successBoxCls}>
          Sending to {plural(result.created, 'client')}
          {result.skipped ? ` (${result.skipped} skipped: no published, repo-linked site)` : ''}.{' '}
          <Link href={`/admin/blog-batch/${result.batchId}`} className="font-heading font-semibold underline">
            Follow progress
          </Link>
        </div>
      )}

      {open && (
        <div className="space-y-3">
          <p className="font-body text-xs text-text-secondary">
            Sends approved version v{approvedVersion}. Each client gets a draft post written in its own voice; locked facts
            and passages are checked in every copy before it&apos;s saved.
          </p>

          {clients.length === 0 ? (
            <p className="font-body text-sm text-text-muted">No clients with a published, repo-linked site are available to you.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search clients"
                  aria-label="Search clients"
                  className={`${inputCls} max-w-xs`}
                />
                <button
                  type="button"
                  className={secondaryBtn}
                  disabled={suggested.size === 0}
                  onClick={() => setSelected((prev) => new Set([...prev, ...suggested]))}
                  title={industryTags.length ? undefined : 'Add an industry tag to get suggestions'}
                >
                  Select suggested ({suggested.size})
                </button>
                {selected.size > 0 && (
                  <button type="button" className={secondaryBtn} onClick={() => setSelected(new Set())}>
                    Clear
                  </button>
                )}
              </div>
              {!industryTags.length && (
                <p className="font-body text-xs text-text-muted">Add an industry tag to see which clients it suits.</p>
              )}

              <ul className="max-h-80 overflow-y-auto divide-y divide-border-default rounded-card border border-border-default">
                {visible.map((c) => (
                  <li key={c.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-surface-subtle">
                      <input
                        type="checkbox"
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        className="accent-brand-cyan"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-body text-sm text-text-primary">{c.firmName ?? c.websiteUrl}</span>
                        {c.firmName && <span className="block truncate font-body text-xs text-text-muted">{c.websiteUrl}</span>}
                      </span>
                      {suggested.has(c.id) && (
                        <span className="inline-flex items-center rounded-badge bg-brand-cyan/10 px-2 py-0.5 font-heading text-[10.5px] font-semibold uppercase tracking-[0.04em] text-brand-cyan-dark">
                          Industry match
                        </span>
                      )}
                      {alreadySent.has(c.id) && (
                        <span className="inline-flex items-center rounded-badge bg-surface-subtle px-2 py-0.5 font-heading text-[10.5px] font-semibold uppercase tracking-[0.04em] text-text-secondary">
                          Has a copy
                        </span>
                      )}
                    </label>
                  </li>
                ))}
                {visible.length === 0 && <li className="px-3 py-2 font-body text-sm text-text-muted">No clients match.</li>}
              </ul>

              <label className={`flex items-center gap-2 font-body text-sm ${authorName ? 'text-text-primary' : 'text-text-muted'}`}>
                <input
                  type="checkbox"
                  checked={attribution && !!authorName}
                  disabled={!authorName}
                  onChange={(e) => setAttribution(e.target.checked)}
                  className="accent-brand-cyan"
                />
                {authorName ? `Add a "Contributed by ${authorName}" line` : 'Add a "Contributed by" line (set an author name first)'}
              </label>

              {error && <div className={errorBoxCls}>{error}</div>}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={primaryBtn}
                  disabled={sending || selected.size === 0 || selected.size > MAX_CLIENTS}
                  onClick={send}
                >
                  {sending ? 'Sending…' : `Send to ${plural(selected.size, 'client')}`}
                </button>
                <button type="button" className={secondaryBtn} disabled={sending} onClick={() => setOpen(false)}>
                  Cancel
                </button>
                {selected.size > MAX_CLIENTS && (
                  <span className="font-body text-xs text-error">Select {MAX_CLIENTS} clients or fewer.</span>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
