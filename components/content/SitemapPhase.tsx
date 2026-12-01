'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import SitemapSection from './SitemapSection'
import { normalizeSitemapHierarchy } from '@/lib/content/sitemap-hierarchy'
import type { ReadinessReport } from '@/lib/content/content-readiness'
import type { PageDirectiveBadge } from '@/lib/content/directive-pipeline'

type SitemapPage = {
  // Stable client-only identity so rows keep focus across edits. React remounts
  // an input when its key changes; keying by url/index churned on every
  // keystroke. `_key` is assigned on load and stripped before persisting.
  _key: string
  url: string
  title: string
  status: 'new' | 'update' | 'existing'
  parent?: string
  notes?: string
  movedFrom?: string
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

const AUTOSAVE_DELAY_MS = 1000

const stripKey = (p: SitemapPage): Omit<SitemapPage, '_key'> => {
  const { _key, ...rest } = p // _key is client-only identity; never persist it
  void _key
  return rest
}

type SectionGroup = {
  title: string
  url: string
  pages: SitemapPage[]
}

function titleFromUrl(url: string): string {
  const seg = url.split('/').filter(Boolean).pop() ?? ''
  const t = seg.replace(/[-_]+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase())
  return t || url
}

function groupBySections(pages: SitemapPage[]): SectionGroup[] {
  const byUrl = new Map(pages.map(p => [p.url, p] as const))
  const isTop = (p: SitemapPage) => !p.parent || p.parent === '/'

  // One section per parent that actually has children — works whether or not the
  // parent hub page itself is in the list (a niche/service hub without its own
  // row still forms a section, instead of dumping children into "Root").
  const childrenByParent = new Map<string, SitemapPage[]>()
  for (const p of pages) {
    if (!isTop(p)) {
      const arr = childrenByParent.get(p.parent as string) ?? []
      arr.push(p)
      childrenByParent.set(p.parent as string, arr)
    }
  }

  const groups: SectionGroup[] = []
  const claimed = new Set<string>()

  for (const [parentUrl, kids] of childrenByParent) {
    const hub = byUrl.get(parentUrl)
    if (hub) claimed.add(hub.url)
    kids.forEach(k => claimed.add(k.url))
    groups.push({
      title: hub?.title || titleFromUrl(parentUrl),
      url: parentUrl,
      pages: hub ? [hub, ...kids] : kids,
    })
  }

  // Remaining top-level pages that aren't section hubs.
  const rest = pages.filter(p => !claimed.has(p.url))
  if (rest.length) groups.unshift({ title: 'Main pages', url: '/', pages: rest })

  return groups
}

export default function SitemapPhase({
  contentJobId,
}: {
  contentJobId: string
}) {
  const [pages, setPages] = useState<SitemapPage[]>([])
  const [readiness, setReadiness] = useState<ReadinessReport | null>(null)
  const [directiveBadges, setDirectiveBadges] = useState<Record<string, PageDirectiveBadge[]>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [proposing, setProposing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // True once the operator edits; drives the debounced draft autosave.
  const [dirty, setDirty] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [hasDraft, setHasDraft] = useState(false)

  const loadSitemap = useCallback(async () => {
    try {
      const res = await fetch(`/api/content-jobs/${contentJobId}/sitemap`)
      if (!res.ok) throw new Error('Failed to load sitemap')
      const data = await res.json()
      setPages((data.pages ?? []).map((p: Omit<SitemapPage, '_key'>) => ({ ...p, _key: crypto.randomUUID() })))
      setReadiness(data.readiness ?? null)
      setDirectiveBadges(data.directiveBadges ?? {})
      setHasDraft(!!data.draft)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [contentJobId])

  useEffect(() => {
    // Data-loading-on-mount pattern: loadSitemap is async and only setState's
    // after fetch resolves, but ESLint flags any indirect setState reference
    // inside an effect body.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadSitemap()
  }, [loadSitemap])

  // Saves run one at a time, in order, so a slow earlier PUT can never land
  // after (and overwrite) a newer one.
  const saveChain = useRef<Promise<void>>(Promise.resolve())
  const pagesRef = useRef(pages)
  const dirtyRef = useRef(dirty)
  useEffect(() => {
    pagesRef.current = pages
    dirtyRef.current = dirty
  }, [pages, dirty])

  const queueSave = useCallback((list: SitemapPage[]) => {
    const body = JSON.stringify({ pages: list.map(stripKey) })
    setSaveState('saving')
    saveChain.current = saveChain.current.then(() =>
      fetch(`/api/content-jobs/${contentJobId}/sitemap`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
      })
        .then(res => {
          setSaveState(res.ok ? 'saved' : 'error')
          if (res.ok) setHasDraft(true)
        })
        .catch(() => setSaveState('error')),
    )
  }, [contentJobId])

  // Debounced autosave. Normalizing the hierarchy (children follow their
  // parent's URL) waits for the same idle moment so it never fights typing.
  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(() => {
      const normalized = normalizeSitemapHierarchy(pages)
      setPages(normalized)
      setDirty(false)
      queueSave(normalized)
    }, AUTOSAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [dirty, pages, queueSave])

  // Leaving with an edit still inside the debounce window: send it anyway.
  useEffect(() => {
    const flush = () => {
      if (!dirtyRef.current) return
      const body = JSON.stringify({ pages: normalizeSitemapHierarchy(pagesRef.current).map(stripKey) })
      // keepalive bodies are capped near 64KB; a bigger one goes as a normal
      // request (survives in-app navigation, may not survive a tab close).
      void fetch(`/api/content-jobs/${contentJobId}/sitemap`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: body.length < 60_000,
      }).catch(() => {})
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [contentJobId])

  // Before Confirm / Regenerate: drop the pending autosave and let in-flight
  // saves finish so none lands after the next step.
  const settleSaves = async () => {
    setDirty(false)
    dirtyRef.current = false
    await saveChain.current
  }

  const groups = groupBySections(pages)

  const handleSectionUpdate = (sectionUrl: string, updatedPages: SitemapPage[]) => {
    setDirty(true)
    setPages(prev => {
      // Replace this section's pages BY STABLE KEY, in place — never reorder the
      // flat array (that churned row indices and dropped input focus per
      // keystroke). Edits keep position; removed pages drop; newly added pages
      // (keys not seen in prev) append at the end.
      const group = groupBySections(prev).find(g => g.url === sectionUrl)
      const oldKeys = new Set((group?.pages ?? []).map(p => p._key))
      const updatedByKey = new Map(updatedPages.map(p => [p._key, p]))
      const prevKeys = new Set(prev.map(p => p._key))

      const kept = prev
        .filter(p => !oldKeys.has(p._key) || updatedByKey.has(p._key))
        .map(p => updatedByKey.get(p._key) ?? p)
      const added = updatedPages.filter(p => !prevKeys.has(p._key))
      // A page whose URL changed takes its children along: re-point their
      // parent so the hierarchy survives the rename.
      const prevByKey = new Map(prev.map(p => [p._key, p]))
      const renames = new Map<string, string>()
      for (const p of updatedPages) {
        const before = prevByKey.get(p._key)
        if (before && before.url !== p.url) renames.set(before.url, p.url)
      }
      const next = [...kept, ...added]
      if (!renames.size) return next
      return next.map(p => {
        const before = prevByKey.get(p._key)
        const moved = before && before.url !== p.url && (p.status === 'update' || p.status === 'existing')
          ? { ...p, movedFrom: p.movedFrom ?? before.url }
          : p
        return moved.parent && renames.has(moved.parent) ? { ...moved, parent: renames.get(moved.parent) } : moved
      })
    })
  }

  const regenerateWithAI = async () => {
    if ((hasDraft || dirty) && !confirm('Regenerating replaces the page list with a fresh AI proposal and discards your edits. Pages you removed stay removed. Continue?')) return
    setProposing(true)
    await settleSaves()
    setError(null)
    try {
      const res = await fetch(`/api/content-jobs/${contentJobId}/sitemap/propose`, {
        method: 'POST',
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error ?? 'Failed to generate proposals')
      }
      window.location.reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate proposals')
      setProposing(false)
    }
  }

  const confirmSitemap = async () => {
    // Validate
    const invalid = pages.find(p => !p.title?.trim() || !p.url?.trim())
    if (invalid) {
      setError('All pages must have a title and URL')
      return
    }
    if (pages.length === 0) {
      setError('At least one page is required')
      return
    }

    setSaving(true)
    await settleSaves()
    setError(null)
    try {
      const payload = normalizeSitemapHierarchy(pages).map(stripKey)
      const res = await fetch(`/api/content-jobs/${contentJobId}/sitemap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pages: payload }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error ?? 'Failed to confirm sitemap')
      }
      window.location.reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save')
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="py-6 text-center">
        <div className="text-sm text-text-muted font-body">Loading sitemap...</div>
      </div>
    )
  }

  const newCount = pages.filter(p => p.status === 'new').length
  const updateCount = pages.filter(p => p.status === 'update').length
  const existingCount = pages.filter(p => p.status === 'existing').length

  // Rough cost estimate: ~3 API calls per page (research + outline + generation)
  const estCalls = pages.length * 3
  const estCost = (pages.length * 0.15).toFixed(2) // ~$0.15 per page average

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-sm font-body text-text-primary">
          <span className="font-semibold">{pages.length} pages</span>
          <span className="text-text-muted ml-2">
            {newCount} new · {updateCount} updates · {existingCount} existing
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs font-body text-text-muted">
          {saveState === 'saving' && <span>Saving edits…</span>}
          {saveState === 'saved' && !dirty && <span className="text-success">Edits saved</span>}
          {saveState === 'error' && <span className="text-error">Couldn&apos;t save edits — keep this tab open and try another change</span>}
          <span>~{estCalls} API calls · Est. ${estCost}</span>
        </div>
      </div>

      <div className="space-y-3">
        {groups.map(group => (
          <SitemapSection
            key={group.url}
            sectionTitle={group.title}
            sectionUrl={group.url}
            pages={group.pages}
            directiveBadges={directiveBadges}
            onUpdate={updated => handleSectionUpdate(group.url, updated)}
          />
        ))}
      </div>

      {error && (
        <div className="bg-error/10 border border-error/20 text-error text-sm font-body rounded-lg px-4 py-2">
          {error}
        </div>
      )}

      {readiness && !readiness.ready && (
        <div className="bg-warning/10 border border-warning/30 text-warning-strong text-sm font-body rounded-lg px-4 py-3">
          <p className="font-heading font-semibold">
            The profile is still thin — generating now will likely produce generic copy.
          </p>
          <p className="mt-1 text-text-secondary">
            Consider enriching the MBP before continuing. Missing or thin:
          </p>
          <ul className="mt-1 list-disc pl-5 text-text-secondary">
            {readiness.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
          <p className="mt-1 text-text-muted text-xs">
            You can still continue — this is a heads-up, not a block.
          </p>
        </div>
      )}

      <div className="pt-2 flex items-center gap-2">
        <button
          onClick={confirmSitemap}
          disabled={saving || proposing || pages.length === 0}
          className="bg-brand-cyan text-text-inverse font-heading font-semibold text-xs px-3.5 py-1.5 rounded-pill transition-all hover:bg-brand-cyan-dark disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {saving ? 'Saving...' : 'Confirm Sitemap & Continue'}
        </button>
        <button
          type="button"
          onClick={regenerateWithAI}
          disabled={proposing || saving}
          className="border border-brand-cyan text-brand-cyan font-heading font-semibold text-xs px-3.5 py-1.5 rounded-pill transition-colors hover:bg-brand-cyan/10 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {proposing ? 'Generating proposals…' : '✨ Regenerate with AI'}
        </button>
      </div>
    </div>
  )
}
