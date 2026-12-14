'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import ThemePreview from './ThemePreview'
import LogoControls, { type LogoSlot } from './LogoControls'
import DesignStudio from '@/components/design-studio/DesignStudio'
import DesignChat, { type ChatSeed } from '@/components/design-studio/DesignChat'
import { useDesignBaseline } from '@/components/design-studio/useDesignBaseline'
import { DEFAULT_CHAT_PAGE } from '@/lib/design/chat-types'
import type { DesignLockDto } from '@/lib/design/locks'
import { generateThemeCss } from '@/lib/content/theme-css-generator'
import { typographyGfUrl } from '@/lib/content/type-pairing-catalog'
import type { PaletteRole } from '@/lib/editor/theme-edit'
import type { FlagsPatch } from './ThemeControls'
import type { ThemeSources, PreviewUrlInfo } from '@/app/api/edit/[id]/theme/_theme'
import { fetchShellWithRetry, type ShellFetchResult } from '@/lib/theme-preview/shell-fetch'
import { canonicalLayout, type LayoutPresets } from '@/lib/design/layout-presets'
import type { PreviewLogos } from '@/lib/theme-preview/compose-srcdoc'

// Regenerate theme.css client-side (generateThemeCss is pure) so a color/font
// pick re-skins the preview instantly, before the draft commit round-trips.
function rebuildThemeCss(
  s: ThemeSources,
  palette: ThemeSources['palette'],
  typography: ThemeSources['typography']
): string {
  return generateThemeCss(
    { palette },
    {
      typography,
      roundness: s.roundness,
      density: s.density,
      visualFeel: s.visualFeel,
      spacing: s.spacing,
      radius: s.radius,
    }
  )
}

export type StudioTab = 'studio' | 'controls'
const STUDIO_TABS: { key: StudioTab; label: string }[] = [
  { key: 'studio', label: 'Studio' },
  { key: 'controls', label: 'Controls' },
]

// Admin-only Theme Studio. Two tabs: Studio (the Design Studio — concepts,
// versions) and Controls (a live 1:1 preview of the client's site with direct
// color/font controls), with ONE AI revision chat beside both (one useChat,
// one thread — switching tabs keeps the conversation and any turn running). The preview fetches a real deployed URL — the
// operator's override (e.g. a Vercel preview deploy before DNS cutover) or the
// canonical site.config.ts siteUrl — and re-skins it with the pending draft
// theme. Changes publish through the editor's existing Review changes → Publish.
export default function ThemeStudio({
  sessionId,
  pendingCount,
  publishing,
  canPublish,
  onPublish,
  onCommitted,
  initialTab = 'controls',
}: {
  sessionId: string
  // Draft commits ahead of live — how many changes are waiting to publish.
  pendingCount: number
  publishing: boolean
  canPublish: boolean
  onPublish: () => void
  // Called after a theme change lands on the draft, so the parent editor can
  // refresh its publish status / Review changes count.
  onCommitted: () => void
  // The editor's Design drawer opens straight onto the Studio tab.
  initialTab?: StudioTab
}) {
  const [info, setInfo] = useState<PreviewUrlInfo | null>(null)
  const [urlInput, setUrlInput] = useState('')
  const [sources, setSources] = useState<ThemeSources | null>(null)
  // The latest sources for event handlers (an optimistic change's rollback).
  const sourcesRef = useRef<ThemeSources | null>(null)
  useEffect(() => {
    sourcesRef.current = sources
  }, [sources])
  const [shellHtml, setShellHtml] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyUrl, setBusyUrl] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The preview URL answered but isn't the Revaltus-built site (422 not_revaltus).
  const [wrongSite, setWrongSite] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [contrastWarnings, setContrastWarnings] = useState<string[]>([])
  // Controls (today's UI) stays the default; Studio is the Design Studio.
  const [tab, setTab] = useState<StudioTab>(initialTab)
  // Once opened, the Studio stays mounted (hidden) like Controls: a chat turn
  // that commits while the admin is on Controls still reaches onThemeChanged,
  // so the Controls preview and the publish count refresh.
  const [studioOpened, setStudioOpened] = useState(initialTab === 'studio')
  const tabRefs = useRef<Partial<Record<StudioTab, HTMLButtonElement | null>>>({})
  // The shared chat: open by default, collapsible. On the Studio tab it works
  // on the page the run was judged on; on Controls, the homepage the preview shows.
  const [chatOpen, setChatOpen] = useState(true)
  const [chatSeed, setChatSeed] = useState<ChatSeed | null>(null)
  const [studioChatPage, setStudioChatPage] = useState(DEFAULT_CHAT_PAGE)
  const [studioReloadKey, setStudioReloadKey] = useState(0)
  const [locks, setLocks] = useState<DesignLockDto[]>([])
  const baseline = useDesignBaseline(sessionId)
  const fixInChat = useCallback((seed: ChatSeed) => {
    setChatSeed(seed)
    setChatOpen(true)
  }, [])
  const seedUsed = useCallback(() => setChatSeed(null), [])
  const selectTab = useCallback((next: StudioTab, focus = false) => {
    setTab(next)
    if (next === 'studio') setStudioOpened(true)
    if (focus) tabRefs.current[next]?.focus()
  }, [])

  const loadSources = useCallback(async () => {
    const res = await fetch(`/api/edit/${sessionId}/theme`)
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(data.error ?? `Failed to load theme (${res.status})`)
    }
    setSources((await res.json()) as ThemeSources)
  }, [sessionId])

  // Fetch the real-site shell (expensive external fetch) + theme sources. No-op
  // with a clear message when no preview URL is set yet. `source` is the
  // preview URL's origin (PreviewUrlInfo.source): unless it is an operator
  // override, a 422 not_revaltus is retried once ~3 s later, since it usually
  // means a cold Vercel-address lookup timed out and fell back to the old
  // site while the address was being cached (see lib/theme-preview/shell-fetch.ts).
  const loadPreview = useCallback(
    async (source: PreviewUrlInfo['source'] | undefined) => {
      setError(null)
      setWrongSite(false)
      setShellHtml(null)
      const fetchShell = async (): Promise<ShellFetchResult> => {
        const res = await fetch(`/api/edit/${sessionId}/theme/shell`)
        if (res.ok) return { ok: true, shellHtml: ((await res.json()) as { shellHtml: string }).shellHtml }
        const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string }
        return { ok: false, status: res.status, error: data.error ?? `Failed to load the preview (${res.status})`, code: data.code }
      }
      const { result, retried } = await fetchShellWithRetry(fetchShell, source)
      if (!result.ok) {
        // 422 not_revaltus: the URL is the client's old site (pre-cutover), not
        // the Revaltus build — shown as a fix-the-URL notice, never a blank frame.
        if (result.code === 'not_revaltus') setWrongSite(true)
        throw new Error(result.error)
      }
      setShellHtml(result.shellHtml)
      // A retry that succeeded used a newly cached Vercel address: refresh the
      // URL bar so it shows what is actually previewed.
      if (retried) {
        const res = await fetch(`/api/edit/${sessionId}/theme/preview-url`)
        if (res.ok) {
          const pi = (await res.json()) as PreviewUrlInfo
          setInfo(pi)
          setUrlInput(pi.effectiveUrl ?? '')
        }
      }
      await loadSources()
    },
    [sessionId, loadSources]
  )

  // Initial load: resolve the preview URL, then load the preview if one exists.
  const init = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/edit/${sessionId}/theme/preview-url`)
      if (!res.ok) throw new Error(`Failed to load preview settings (${res.status})`)
      const pi = (await res.json()) as PreviewUrlInfo
      setInfo(pi)
      setUrlInput(pi.effectiveUrl ?? '')
      if (pi.effectiveUrl) await loadPreview(pi.source)
      else setError('No preview URL set. Enter the site URL above (e.g. https://acme.vercel.app) and load it.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [sessionId, loadPreview])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void init()
  }, [init])

  // Save the preview-URL override (empty clears it → the default: the site's
  // verified Vercel address, else site.config siteUrl), then reload the
  // preview against the new URL.
  const saveUrl = useCallback(
    async (value: string | null) => {
      setBusyUrl(true)
      setError(null)
      setWrongSite(false)
      try {
        const res = await fetch(`/api/edit/${sessionId}/theme/preview-url`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ previewUrl: value }),
        })
        const data = (await res.json().catch(() => ({}))) as PreviewUrlInfo & { error?: string }
        if (!res.ok) throw new Error(data.error ?? `Failed to save (${res.status})`)
        setInfo(data)
        setUrlInput(data.effectiveUrl ?? '')
        if (data.effectiveUrl) await loadPreview(data.source)
        else {
          setShellHtml(null)
          setError('No preview URL set. Enter the site URL above and load it.')
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save the preview URL')
      } finally {
        setBusyUrl(false)
      }
    },
    [sessionId, loadPreview]
  )

  // Commit a palette/typography change to the draft branch (+ MBP sync) via the
  // direct PATCH endpoint, then reconcile with the server's canonical sources.
  //
  // PATCHes are serialized through a promise queue: each one commits to the
  // draft branch, so two in flight at once (quick color + font change) raced
  // on the branch ref and the loser failed or clobbered the other.
  type ThemePatch = { palette?: Partial<Record<PaletteRole, string>>; typography?: Record<string, string>; flags?: FlagsPatch; layout?: LayoutPresets }
  const commitQueueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingCommitsRef = useRef(0)
  // Resolves true when the commit landed (false: refused or failed — the
  // error is already shown), so an optimistic change can roll itself back.
  const commitThemeNow = useCallback(
    async (patch: ThemePatch): Promise<boolean> => {
      setSaveError(null)
      try {
        const res = await fetch(`/api/edit/${sessionId}/theme`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        })
        const data = (await res.json().catch(() => ({}))) as {
          error?: string
          contrastWarnings?: string[]
        }
        if (!res.ok) throw new Error(data.error ?? `Failed to save (${res.status})`)
        setContrastWarnings(Array.isArray(data.contrastWarnings) ? data.contrastWarnings : [])
        await loadSources().catch(() => {})
        onCommitted()
        return true
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Failed to save theme change')
        // Undo the optimistic preview (e.g. a 422 for a locked lever).
        await loadSources().catch(() => {})
        return false
      }
    },
    [sessionId, loadSources, onCommitted]
  )
  // Every draft commit from the Controls (theme PATCH, logo upload) runs
  // through this one queue.
  const enqueueCommit = useCallback((task: () => Promise<boolean>) => {
    pendingCommitsRef.current += 1
    setSaving(true)
    const run = commitQueueRef.current.then(task).finally(() => {
      pendingCommitsRef.current -= 1
      if (pendingCommitsRef.current === 0) setSaving(false)
    })
    commitQueueRef.current = run.then(
      () => {},
      () => {}
    )
    return run
  }, [])
  const commitTheme = useCallback(
    (patch: ThemePatch) => enqueueCommit(() => commitThemeNow(patch)),
    [enqueueCommit, commitThemeNow]
  )

  // Logo upload / footer-logo removal. brand.json's sha is read when the task
  // RUNS (after any earlier queued commit refreshed the sources), so a palette
  // change just before an upload doesn't trip the stale guard.
  const [logoNotices, setLogoNotices] = useState<string[]>([])
  const logoRequest = useCallback(
    async (send: (brandSha: string) => Promise<Response>): Promise<boolean> => {
      setSaveError(null)
      setLogoNotices([])
      try {
        const brandSha = sourcesRef.current?.brandSha
        if (!brandSha) throw new Error('Reload the Theme Studio and try again.')
        const res = await send(brandSha)
        const data = (await res.json().catch(() => ({}))) as { error?: string; notices?: string[]; warning?: string }
        if (!res.ok) throw new Error(data.error ?? `Failed to save the logo (${res.status})`)
        setLogoNotices([...(data.warning ? [data.warning] : []), ...(Array.isArray(data.notices) ? data.notices : [])])
        await loadSources().catch(() => {})
        onCommitted()
        return true
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Failed to save the logo')
        return false
      }
    },
    [loadSources, onCommitted]
  )
  const uploadLogo = useCallback(
    (slot: LogoSlot, file: File) =>
      void enqueueCommit(() =>
        logoRequest((brandSha) => {
          const form = new FormData()
          form.append('file', file)
          form.append('slot', slot)
          form.append('brandSha', brandSha)
          return fetch(`/api/edit/${sessionId}/theme/logo`, { method: 'POST', body: form })
        })
      ),
    [enqueueCommit, logoRequest, sessionId]
  )
  const removeFooterLogo = useCallback(
    () =>
      void enqueueCommit(() =>
        logoRequest((brandSha) =>
          fetch(`/api/edit/${sessionId}/theme/logo?slot=footer&brandSha=${encodeURIComponent(brandSha)}`, { method: 'DELETE' })
        )
      ),
    [enqueueCommit, logoRequest, sessionId]
  )

  // The draft logo files as data: URLs — the sandboxed preview frame can't
  // send the admin session cookie, so it can't load the asset route itself.
  const primaryPath = sources?.logo?.primary ?? null
  const footerPath = sources?.logo?.footer ?? null
  const [logoImages, setLogoImages] = useState<PreviewLogos>({ primary: null, footer: null })
  useEffect(() => {
    let cancelled = false
    const toDataUrl = async (path: string | null): Promise<string | null> => {
      if (!path) return null
      try {
        const res = await fetch(`/api/edit/${sessionId}/asset?path=${encodeURIComponent(path)}`)
        if (!res.ok) return null
        const blob = await res.blob()
        return await new Promise<string | null>((resolve) => {
          const reader = new FileReader()
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
          reader.onerror = () => resolve(null)
          reader.readAsDataURL(blob)
        })
      } catch {
        return null
      }
    }
    void Promise.all([toDataUrl(primaryPath), toDataUrl(footerPath)]).then(([primary, footer]) => {
      if (!cancelled) setLogoImages({ primary, footer })
    })
    return () => {
      cancelled = true
    }
  }, [sessionId, primaryPath, footerPath])

  // Live (local) preview while dragging the picker — regenerate theme.css from
  // the new palette without a round-trip.
  const previewPalette = useCallback((role: PaletteRole, hex: string) => {
    setSources((s) => {
      if (!s) return s
      const palette = { ...s.palette, [role]: hex }
      return { ...s, palette, themeCss: rebuildThemeCss(s, palette, s.typography) }
    })
  }, [])

  const commitPalette = useCallback(
    (role: PaletteRole, hex: string) => void commitTheme({ palette: { [role]: hex } }),
    [commitTheme]
  )

  // Font change is discrete: preview instantly (new families + rebuilt fonts
  // URL) and commit in the same action.
  const changeFont = useCallback(
    (slot: 'headingFont' | 'bodyFont' | 'accentFont', font: string) => {
      setSources((s) => {
        if (!s) return s
        const typography = { ...s.typography, [slot]: font }
        typography.googleFontsUrl = typographyGfUrl(typography)
        return { ...s, typography, themeCss: rebuildThemeCss(s, s.palette, typography) }
      })
      void commitTheme({ typography: { [slot]: font } })
    },
    [commitTheme]
  )

  // Treatment flags (headline/eyebrow/dark sections/logo size). Update the local display
  // immediately and commit to design.json. Headline/eyebrow preview instantly
  // (ThemePreview rewrites the <html> data-attributes); dark sections only
  // show after the site rebuilds on the updated template (see ThemeControls
  // note), so no client-side theme.css rebuild is needed here.
  const changeFlags = useCallback(
    (patch: FlagsPatch) => {
      setSources((s) => (s ? { ...s, ...patch } : s))
      void commitTheme({ flags: patch })
    },
    [commitTheme]
  )

  // Layout presets (template 2026.09.9): preview instantly (ThemePreview sets
  // the html[data-c5-layout-*] attributes from sources.layout) and commit to
  // design.json through the same PATCH. The server re-checks the capability.
  // A refused (422: locked) or failed commit rolls the optimistic change back:
  // the patched presets return to their previous values, then the server's
  // sources are re-read when reachable.
  const changeLayout = useCallback(
    (patch: LayoutPresets) => {
      const before = sourcesRef.current?.layout
      const previous = Object.fromEntries(Object.keys(patch).map((k) => [k, before?.[k as keyof LayoutPresets] ?? 'default'])) as LayoutPresets
      setSources((s) => (s ? { ...s, layout: canonicalLayout({ ...(s.layout ?? {}), ...patch }) } : s))
      void commitTheme({ layout: patch }).then((ok) => {
        if (ok) return
        setSources((s) => (s ? { ...s, layout: canonicalLayout({ ...(s.layout ?? {}), ...previous }) } : s))
        loadSources().catch(() => {})
      })
    },
    [commitTheme, loadSources]
  )

  // Only an operator-typed URL is an override; the auto-derived Vercel
  // address (even when cached in preview_url) is the default.
  const overrideSet = info?.source === 'override'

  // A chat commit (or a lock / unlock) changed the draft theme: refresh the
  // Controls preview, the Studio's versions and the editor's publish status.
  const chatCommitted = useCallback(() => {
    void loadSources().catch(() => {})
    setStudioReloadKey((k) => k + 1)
    onCommitted()
  }, [loadSources, onCommitted])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="tablist"
        aria-label="Theme Studio mode"
        onKeyDown={(e) => {
          // WAI-ARIA tabs: arrows / Home / End move between tabs (one Tab stop).
          const i = STUDIO_TABS.findIndex((t) => t.key === tab)
          let j = -1
          if (e.key === 'ArrowRight') j = (i + 1) % STUDIO_TABS.length
          else if (e.key === 'ArrowLeft') j = (i - 1 + STUDIO_TABS.length) % STUDIO_TABS.length
          else if (e.key === 'Home') j = 0
          else if (e.key === 'End') j = STUDIO_TABS.length - 1
          if (j < 0) return
          e.preventDefault()
          selectTab(STUDIO_TABS[j].key, true)
        }}
        className="flex items-center gap-1 border-b border-border-default bg-surface-card px-6 py-1.5"
      >
        {STUDIO_TABS.map((t) => (
          <button
            key={t.key}
            ref={(el) => {
              tabRefs.current[t.key] = el
            }}
            type="button"
            role="tab"
            id={`theme-tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`theme-panel-${t.key}`}
            tabIndex={tab === t.key ? 0 : -1}
            onClick={() => selectTab(t.key)}
            className={[
              'rounded-pill px-3.5 py-1 font-heading text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-cyan',
              tab === t.key ? 'bg-brand-navy text-text-inverse' : 'text-text-secondary hover:bg-surface-subtle hover:text-brand-navy',
            ].join(' ')}
          >
            {t.label}
          </button>
        ))}
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setChatOpen((o) => !o)}
          aria-expanded={chatOpen}
          aria-controls="theme-ai-chat"
          className="rounded-pill border border-border-default px-3 py-1 font-heading text-xs font-semibold text-text-secondary transition-colors hover:border-brand-cyan hover:text-brand-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-cyan"
        >
          {chatOpen ? 'Hide AI chat' : 'AI chat'}
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {studioOpened && (
        <div
          id="theme-panel-studio"
          role="tabpanel"
          aria-labelledby="theme-tab-studio"
          hidden={tab !== 'studio'}
          className={tab === 'studio' ? 'flex min-h-0 flex-1' : 'hidden'}
        >
          <DesignStudio
            sessionId={sessionId}
            onThemeChanged={() => {
              // Refresh the Controls preview AND the parent editor's publish status.
              void loadSources().catch(() => {})
              onCommitted()
            }}
            onChatPage={setStudioChatPage}
            onFixInChat={fixInChat}
            reloadKey={studioReloadKey}
          />
        </div>
      )}
      {/* Controls stays mounted while hidden so the preview keeps its state. */}
      <div
        id="theme-panel-controls"
        role="tabpanel"
        aria-labelledby="theme-tab-controls"
        hidden={tab !== 'controls'}
        className={tab === 'controls' ? 'flex min-h-0 flex-1' : 'hidden'}
      >
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-border-default bg-surface-default px-6 py-2.5">
          <div className="min-w-0">
            <h1 className="font-heading text-sm font-semibold text-brand-navy">Theme &amp; styling</h1>
            <p className="font-body text-xs text-text-muted">
              Live preview. Click a color or choose fonts below, or ask the AI chat on the right (screenshots welcome). Then Publish.
            </p>
          </div>
          <button
            type="button"
            onClick={onPublish}
            disabled={!canPublish}
            title={
              pendingCount === 0
                ? 'Nothing new to publish'
                : 'Deploy your draft theme changes to the live site'
            }
            className="shrink-0 whitespace-nowrap rounded-pill bg-brand-navy px-4 py-1.5 font-heading text-xs font-semibold text-text-inverse transition-all hover:bg-brand-navy-dark disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-muted"
          >
            {publishing ? 'Publishing…' : pendingCount > 0 ? `Publish to live (${pendingCount})` : 'Published'}
          </button>
        </div>

        {/* Preview URL bar — the deployed site to preview: an operator
            override, else the site's verified Vercel address, else the
            site.config siteUrl (refused with a notice when it is the old,
            pre-cutover site). */}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void saveUrl(urlInput.trim() === '' ? null : urlInput.trim())
          }}
          className="flex flex-wrap items-center gap-2 border-b border-border-default bg-surface-subtle px-6 py-2"
        >
          <label htmlFor="preview-url" className="font-heading text-xs font-semibold text-text-secondary">
            Preview URL
          </label>
          <input
            id="preview-url"
            type="url"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://acme.vercel.app"
            className="min-w-0 flex-1 rounded-pill border border-border-default bg-surface-card px-3.5 py-1.5 font-body text-xs focus:border-brand-cyan focus:outline-none"
          />
          <button
            type="submit"
            disabled={busyUrl}
            className="rounded-pill bg-brand-cyan px-3.5 py-1.5 font-heading text-xs font-semibold text-text-inverse transition-all hover:bg-brand-cyan-dark disabled:opacity-50"
          >
            {busyUrl ? 'Loading…' : 'Load preview'}
          </button>
          {overrideSet && (
            <button
              type="button"
              onClick={() => void saveUrl(null)}
              disabled={busyUrl}
              title="Clear the custom URL and use the site's Vercel address (or its configured URL when there is none)"
              className="rounded-pill border border-border-default px-3 py-1.5 font-heading text-xs font-semibold text-text-secondary transition-colors hover:text-brand-navy disabled:opacity-50"
            >
              Reset to default
            </button>
          )}
          <span className="w-full font-body text-[11px] text-text-muted">
            {info?.source === 'override'
              ? 'Using a custom preview URL.'
              : info?.source === 'vercel'
                ? `Using the site's Vercel address.${info.configUrl ? ` Site URL: ${info.configUrl}` : ''}`
                : info?.configUrl
                  ? "Using the site's configured URL. Enter the site's Vercel address above to preview it before DNS cutover."
                  : "Set the deployed site URL to preview (e.g. the site's Vercel address)."}
          </span>
          {info?.autoDetectError && (
            <span role="status" className="w-full font-body text-[11px] text-warning-strong">
              {info.autoDetectError} Enter the address above.
            </span>
          )}
        </form>

        {loading ? (
          <div className="flex flex-1 items-center justify-center font-body text-sm text-text-muted">
            Loading the site…
          </div>
        ) : error ? (
          <div
            role="alert"
            className={[
              'flex flex-1 items-center justify-center px-6 text-center font-body text-sm',
              wrongSite ? 'text-warning-strong' : 'text-error',
            ].join(' ')}
          >
            {error}
          </div>
        ) : shellHtml && sources ? (
          <>
            {saveError && (
              <div className="border-b border-border-default bg-error/10 px-4 py-1.5 font-body text-[11px] text-error">
                {saveError}
              </div>
            )}
            {logoNotices.length > 0 && (
              <div className="flex items-start justify-between gap-3 border-b border-border-default bg-warning/10 px-4 py-1.5 font-body text-[11px] text-warning-strong">
                <ul className="space-y-0.5">
                  {logoNotices.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => setLogoNotices([])}
                  aria-label="Dismiss logo notes"
                  className="shrink-0 font-heading font-semibold hover:text-brand-navy"
                >
                  ×
                </button>
              </div>
            )}
            <ThemePreview
              shellHtml={shellHtml}
              sources={sources}
              saving={saving}
              contrastWarnings={contrastWarnings}
              onPreviewPalette={previewPalette}
              onCommitPalette={commitPalette}
              onChangeFont={changeFont}
              onChangeFlags={changeFlags}
              onChangeLayout={changeLayout}
              logos={logoImages}
              locks={locks}
              logoSlot={
                <LogoControls
                  logo={sources.logo}
                  images={logoImages}
                  saving={saving}
                  onUpload={uploadLogo}
                  onRemoveFooter={removeFooterLogo}
                />
              }
            />
          </>
        ) : null}
      </div>
      </div>
      </div>
      {/* Hidden, never unmounted: a running turn, the composer and the locks survive a collapse. */}
      <aside
        id="theme-ai-chat"
        aria-label="AI design chat"
        hidden={!chatOpen}
        className={chatOpen ? 'flex w-[420px] max-w-[45vw] shrink-0 flex-col gap-3 overflow-y-auto border-l border-border-default bg-surface-subtle p-4' : 'hidden'}
      >
        {baseline.status === 'error' && (
          <p role="alert" className="rounded-lg border border-error/20 bg-error/10 px-3 py-2 font-body text-[11px] text-error">
            {baseline.error} Changes can’t be saved until this is fixed in the Studio tab.
          </p>
        )}
        {baseline.status === 'loading' ? (
          <p className="font-body text-xs text-text-muted">Preparing the design chat…</p>
        ) : (
          <DesignChat
            sessionId={sessionId}
            page={tab === 'studio' ? studioChatPage : DEFAULT_CHAT_PAGE}
            seed={chatSeed}
            onSeedUsed={seedUsed}
            onCommitted={chatCommitted}
            onLocksChange={setLocks}
            title="AI design chat"
          />
        )}
      </aside>
      </div>
    </div>
  )
}
