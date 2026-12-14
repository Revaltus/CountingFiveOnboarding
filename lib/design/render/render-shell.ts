// Server-only, and deliberately light (no renderer, no image libraries) so
// routes that must not bundle the renderer can still check the preview site:
// resolve the client's preview URL + page and fetch its re-skinnable shell.
import { configFallbackHint, describeDeriveFailure, resolvePreviewSiteUrl } from '@/lib/theme-preview/site-url'
import { resolvePreviewPageUrl } from '@/lib/theme-preview/page-path'
import { buildPreviewShell } from '@/lib/theme-preview/build-preview-shell'

export type RenderShell = { origin: string; shellHtml: string }

// A live-site 5xx (Vercel's 508 recursion refusal when the fetch runs deep in
// a step chain, or a site briefly down) is transient: the caller may retry it
// from a fresh chain. Anything else (no preview URL, a 4xx, a blocked URL,
// not HTML) is not — nor is any failure of the site.config siteUrl fallback,
// which before cutover is the client's old site and won't heal by retrying.
export function isRetryableShellStatus(status: number | undefined): boolean {
  return status !== undefined && status >= 500 && status <= 599
}

export async function loadRenderShell(
  target: { jobId: string; githubRepo: string },
  pagePath: string
): Promise<{ ok: true; shell: RenderShell; path: string } | { ok: false; reason: string; retryable: boolean }> {
  const { url: siteUrl, source } = await resolvePreviewSiteUrl(target)
  if (!siteUrl) return { ok: false, reason: 'No preview URL is set for this client.', retryable: false }
  const page = resolvePreviewPageUrl(siteUrl, pagePath)
  if (!page.ok) return { ok: false, reason: page.reason, retryable: false }
  const shell = await buildPreviewShell(page.url)
  if (!shell.ok) {
    if (source !== 'config') return { ok: false, reason: shell.reason, retryable: isRetryableShellStatus(shell.status) }
    // The not-Revaltus message already explains the old-site case.
    const derive = describeDeriveFailure(target.githubRepo)
    const reason =
      shell.code === 'not_revaltus'
        ? [shell.reason, ...(derive ? [derive] : [])].join(' ')
        : `${shell.reason} ${configFallbackHint(target.githubRepo, siteUrl)}`
    return { ok: false, reason, retryable: false }
  }
  return { ok: true, shell: { origin: shell.origin, shellHtml: shell.shellHtml }, path: page.path }
}
