'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { normalizeRepoInput } from '@/lib/github/repo-slug'

const SLUG_HINT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/

export default function GithubRepoConnector({
  contentJobId,
  initialRepo,
  defaultOrg,
}: {
  contentJobId: string
  initialRepo: string | null
  defaultOrg: string | null
}) {
  const router = useRouter()
  const [current, setCurrent] = useState<string | null>(initialRepo)
  const [editing, setEditing] = useState<boolean>(initialRepo === null)
  const [draft, setDraft] = useState<string>(initialRepo ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [seeding, setSeeding] = useState(false)
  const [seedMsg, setSeedMsg] = useState<string | null>(null)
  const [seedError, setSeedError] = useState<string | null>(null)

  const seedRepo = async () => {
    setSeeding(true)
    setSeedMsg(null)
    setSeedError(null)
    try {
      const res = await fetch(`/api/content-jobs/${contentJobId}/seed-repo`, { method: 'POST' })
      const data = (await res.json().catch(() => ({}))) as {
        seeded?: boolean
        skipped?: string
        fileCount?: number
        skippedWorkflowFiles?: number
        error?: string
      }
      if (!res.ok) throw new Error(data.error ?? `Request failed: ${res.status}`)
      const workflowNote = data.skippedWorkflowFiles
        ? ` Skipped ${data.skippedWorkflowFiles} .github/workflows file(s) — grant the App "Workflows" permission and re-seed to include them.`
        : ''
      setSeedMsg(
        (data.seeded
          ? `Seeded ${data.fileCount} template file(s) to the repo.${workflowNote}`
          : 'Repo already has template files — nothing to seed.') +
          ' Next: push the generated pages with Publish site live (or Assemble package) in the Deliverables step below. Until then the editor shows only the template.'
      )
    } catch (err) {
      setSeedError(err instanceof Error ? err.message : 'Seed failed')
    } finally {
      setSeeding(false)
    }
  }

  const repoUrl = (slug: string): string => {
    return slug.includes('/')
      ? `https://github.com/${slug}`
      : defaultOrg
        ? `https://github.com/${defaultOrg}/${slug}`
        : `https://github.com/${slug}`
  }

  const save = async (nextValue: string | null) => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/content-jobs/${contentJobId}/github-repo`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ githubRepo: nextValue }),
      })
      if (!res.ok) {
        const data = (await res.json()) as { error?: string }
        throw new Error(data.error ?? `Request failed: ${res.status}`)
      }
      const data = (await res.json()) as { githubRepo: string | null }
      setCurrent(data.githubRepo)
      setDraft(data.githubRepo ?? '')
      setEditing(data.githubRepo === null)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const slug = normalizeRepoInput(draft)
    if (!slug) {
      setError('Enter a repo slug')
      return
    }
    if (!SLUG_HINT_RE.test(slug)) {
      setError('Use the form "acmetax-site" or "countingfive/acmetax-site".')
      return
    }
    void save(slug)
  }

  const isDirty = normalizeRepoInput(draft) !== (current ?? '')

  return (
    <section className="bg-surface-card border border-border-default rounded-lg p-4 mb-6">
      <div className="flex items-baseline justify-between mb-3">
        <h2 className="text-sm font-heading font-semibold text-brand-navy">
          GitHub repo (for the in-admin editor)
        </h2>
        {current && !editing && (
          <button
            onClick={() => setEditing(true)}
            className="text-xs font-heading text-text-muted hover:text-brand-cyan transition-colors"
          >
            Change
          </button>
        )}
      </div>

      {current && !editing ? (
        <div className="space-y-2">
          <div className="flex items-center gap-3 text-sm font-body text-text-primary">
            <span className="font-mono">{current}</span>
            <a
              href={repoUrl(current)}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-heading text-brand-cyan hover:text-brand-navy"
            >
              Open on GitHub ↗
            </a>
          </div>
          <p className="text-xs font-body text-text-muted">
            Linking and seeding only set up the template. The generated pages
            reach this repo when you run <span className="font-semibold">Publish site live</span> or{' '}
            <span className="font-semibold">Assemble package</span> in the Deliverables step.
          </p>

          <div className="pt-2 border-t border-border-default space-y-2">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={seedRepo}
                disabled={seeding}
                className="border border-brand-cyan text-brand-cyan font-heading font-semibold text-xs px-3.5 py-1.5 rounded-pill transition-all hover:bg-brand-cyan hover:text-text-inverse disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {seeding ? 'Seeding…' : 'Seed from template'}
              </button>
              <span className="text-xs font-body text-text-muted">
                One-time: copies the blank site template into an empty repo (no generated pages). Skips if it already has the template.
              </span>
            </div>
            {seedMsg && <p className="text-xs font-body text-success">{seedMsg}</p>}
            {seedError && <p className="text-xs font-body text-error">{seedError}</p>}
          </div>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-2">
          <label className="block text-xs font-heading text-text-secondary">
            Repo slug
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={defaultOrg ? `e.g. acmetax-site (under ${defaultOrg}) or owner/name` : 'e.g. owner/name'}
              disabled={busy}
              className="flex-1 text-sm font-mono px-3 py-2 rounded border border-border-default focus:border-brand-cyan focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={busy || !isDirty}
              className="bg-brand-cyan disabled:bg-surface-subtle disabled:text-text-muted text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 rounded-pill transition-all hover:bg-brand-cyan-dark disabled:cursor-not-allowed"
            >
              {busy ? 'Saving…' : current ? 'Update' : 'Connect'}
            </button>
            {current && (
              <button
                type="button"
                onClick={() => {
                  if (confirm(`Disconnect ${current}? Editing will be disabled until reconnected.`)) {
                    void save(null)
                  }
                }}
                disabled={busy}
                className="text-xs font-heading text-text-muted hover:text-error transition-colors disabled:opacity-50"
              >
                Disconnect
              </button>
            )}
            {current && !isDirty && editing && (
              <button
                type="button"
                onClick={() => { setEditing(false); setError(null); setDraft(current) }}
                className="text-xs font-heading text-text-muted hover:text-brand-navy transition-colors"
              >
                Cancel
              </button>
            )}
          </div>
          <p className="text-xs font-body text-text-muted">
            Bare slug like <code className="font-mono">acmetax-site</code> defaults to <code className="font-mono">{defaultOrg ?? 'GITHUB_ORG'}</code>; otherwise use <code className="font-mono">owner/name</code>.
          </p>
          {error && <p className="text-xs font-body text-error">{error}</p>}
        </form>
      )}
    </section>
  )
}
