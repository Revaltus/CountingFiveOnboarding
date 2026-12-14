import { NextResponse } from 'next/server'
import { resolveEditContext } from '../../_helpers'
import { buildPreviewShell } from '@/lib/theme-preview/build-preview-shell'
import { configFallbackHint, describeDeriveFailure, resolvePreviewSiteUrl } from '@/lib/theme-preview/site-url'
import { resolvePreviewPageUrl } from '@/lib/theme-preview/page-path'
import { internalError } from '@/lib/api/errors'

export const runtime = 'nodejs'
export const maxDuration = 30

// GET a re-skinnable shell of the client's REAL deployed site (homepage) for the
// Theme Studio preview. Admin-only. Fetched once per studio session; the client
// re-skins it locally as the theme sources change. The deployed host comes from
// resolvePreviewSiteUrl (operator override → the repo's Vercel alias → site.config
// siteUrl on MAIN), never client input. A page without the Revaltus template
// marker is refused with a 422 (see lib/theme-preview/revaltus-marker.ts).
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await resolveEditContext(id)
  if (ctx instanceof NextResponse) return ctx
  const { githubRepo } = ctx

  const user = ctx.user
  if (!user.isAdmin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  let siteUrl: string | null
  let source: 'override' | 'vercel' | 'config'
  try {
    ;({ url: siteUrl, source } = await resolvePreviewSiteUrl({ jobId: ctx.jobId, githubRepo }))
  } catch (err) {
    return internalError('theme-shell', err, 'Could not look up the preview URL.')
  }
  if (!siteUrl) {
    return NextResponse.json(
      { error: 'No preview URL is set for this client. Add one above to preview the site.' },
      { status: 409 }
    )
  }

  // Optional ?path= previews another page of the same site (Design Studio
  // multi-page preview). Decoded + same-origin checked before any fetch.
  const page = resolvePreviewPageUrl(siteUrl, new URL(req.url).searchParams.get('path'))
  if (!page.ok) return NextResponse.json({ error: page.reason }, { status: 400 })

  const shell = await buildPreviewShell(page.url)
  if (!shell.ok) {
    // A reachable page without the Revaltus marker (the client's old site
    // before DNS cutover) is an operator-fixable config problem, not a 502.
    if (shell.code === 'not_revaltus') {
      const derive = source === 'config' ? describeDeriveFailure(githubRepo) : null
      return NextResponse.json({ error: derive ? `${shell.reason} ${derive}` : shell.reason, code: shell.code }, { status: 422 })
    }
    // Any failure of the site.config fallback is the same operator-fixable
    // problem (the old site), shown as the same fix-the-URL notice.
    if (source === 'config') {
      return NextResponse.json({ error: `${shell.reason} ${configFallbackHint(githubRepo, siteUrl)}`, code: 'not_revaltus' }, { status: 422 })
    }
    return NextResponse.json({ error: shell.reason }, { status: 502 })
  }
  return NextResponse.json({ origin: shell.origin, shellHtml: shell.shellHtml, path: page.path })
}
