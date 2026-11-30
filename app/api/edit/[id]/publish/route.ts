import { NextResponse, after } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { resolveEditContext } from '../_helpers'
import { canPublish } from '@/lib/auth/access'
import { getLibrarySelectionStatus } from '@/lib/content/library-inclusion'
import { getArticleImportStatus } from '@/lib/content/article-import-inclusion'
import { getDraftImageCoverage } from '@/lib/content/repull-images'
import {
  ensureDraftBranch,
  mergeDraftToMain,
  fastForwardDraftToMain,
} from '@/lib/github/repo-files'
import { createServerClient } from '@/lib/supabase/server'
import { pingIndexNowForChanges, stampLastmodOnDraft } from '@/lib/content/lastmod-repo'
import type { ChangedPath } from '@/lib/content/lastmod-manifest'

export const runtime = 'nodejs'
// Publishing makes 3–4 sequential GitHub round-trips (ensureDraftBranch →
// mergeDraftToMain → fastForwardDraftToMain). Without this the Vercel default (~10s)
// can 504 mid-merge, leaving the operator unsure whether main advanced.
export const maxDuration = 60

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const ctx = await resolveEditContext(id)
  if (ctx instanceof NextResponse) return ctx

  // Pushing to live is denied to editors (content users who can stage but not
  // publish). resolveEditContext already resolved the caller — reuse ctx.user
  // rather than a second getCurrentUser() round-trip.
  if (!canPublish(ctx.user)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Don't ship a new site before its included library articles have been drafted
  // into the repo draft — publishing (draft→main) while selections are still
  // pending/drafting merges WITHOUT them, so they'd only appear after a second
  // publish. The Deliverables one-click flow runs them first; this closes the gap
  // for a direct editor publish. Terminal (complete/error/none) is allowed — an
  // errored article is a surfaced failure the operator already saw, not a reason
  // to block the whole site indefinitely.
  const libraryStatus = await getLibrarySelectionStatus(ctx.jobId)
  if (!libraryStatus.terminal) {
    const remaining = libraryStatus.pending + libraryStatus.drafting
    return NextResponse.json(
      {
        error: `${remaining} included library article${remaining === 1 ? '' : 's'} ${remaining === 1 ? "hasn't" : "haven't"} finished generating yet. Run them from the Deliverables step, then publish.`,
        libraryPending: true,
        status: libraryStatus,
      },
      { status: 409 }
    )
  }

  // Same gate for verbatim article imports — publishing while an import is still
  // pending/drafting would merge WITHOUT it. Terminal (complete/error/none) is allowed.
  const importStatus = await getArticleImportStatus(ctx.jobId)
  if (!importStatus.terminal) {
    const remaining = importStatus.pending + importStatus.drafting
    return NextResponse.json(
      {
        error: `${remaining} imported article${remaining === 1 ? '' : 's'} ${remaining === 1 ? "hasn't" : "haven't"} finished importing yet. Run them from the Deliverables step, then publish.`,
        importsPending: true,
        status: importStatus,
      },
      { status: 409 }
    )
  }

  // Don't merge a draft that still references unresolved images — the live site
  // would render "Image not found". The Deliverables one-click flow checks this
  // client-side; this closes the gap for a direct editor publish.
  const coverage = await getDraftImageCoverage(ctx.jobId)
  if (!coverage.ok) {
    return NextResponse.json(
      {
        error: `${coverage.missing.length} image${coverage.missing.length === 1 ? '' : 's'} on this site ${coverage.missing.length === 1 ? "hasn't" : "haven't"} resolved yet. Re-pull images from the editor's ••• menu, then publish.`,
        imagesMissing: true,
        missing: coverage.missing,
      },
      { status: 409 }
    )
  }

  try {
    await ensureDraftBranch(ctx.githubRepo)
    // Record which pages/posts this publish changes (content/lastmod.json →
    // honest sitemap <lastmod>). Non-fatal: a failure only costs the dates.
    let changes: ChangedPath[] = []
    try {
      changes = await stampLastmodOnDraft(ctx.githubRepo, new Date())
    } catch (stampErr) {
      console.error('[publish] lastmod stamp failed (non-fatal):', stampErr)
    }
    const result = await mergeDraftToMain(ctx.githubRepo)
    if (result.merged && changes.length > 0) {
      const repo = ctx.githubRepo
      after(async () => {
        try {
          const { data } = await createServerClient()
            .from('sessions')
            .select('live_site_url')
            .eq('id', ctx.sessionId)
            .maybeSingle()
          const r = await pingIndexNowForChanges({ slug: repo, liveSiteUrl: data?.live_site_url ?? null, changes })
          if (r.pinged > 0) console.warn(`[publish] IndexNow: ${r.pinged} URL(s) for ${repo}`)
        } catch (pingErr) {
          console.warn('[publish] IndexNow ping failed (non-fatal):', pingErr)
        }
      })
    }
    if (result.merged) {
      // The publish (draft→main) already succeeded. Moving draft up to the new
      // main is housekeeping, and it is a NON-forced fast-forward: an edit that
      // landed on draft after the merge makes it fail, and draft is simply left
      // in place (a force reset here used to silently discard that edit). A
      // failure is non-fatal — don't 500 a live publish.
      try {
        await fastForwardDraftToMain(ctx.githubRepo)
      } catch (ffErr) {
        console.error('[publish] draft fast-forward after merge failed (non-fatal):', ffErr)
      }
    }
    return NextResponse.json(result)
  } catch (err) {
    return internalError('edit:publish', err, 'Publish failed')
  }
}
