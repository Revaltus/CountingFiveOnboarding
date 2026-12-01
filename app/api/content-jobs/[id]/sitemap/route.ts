import { after, NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { readJsonBody } from '@/app/api/_json'
import { createServerClient } from '@/lib/supabase/server'
import { requireContentJobAccess } from '@/lib/auth/access'
import { reviewContentForMbpImpact } from '@/lib/mbp/impact-review'
import { runResearchPipeline } from '@/lib/content/research-pipeline'
import { assessContentReadiness } from '@/lib/content/content-readiness'
import { normUrl } from '@/lib/content/sitemap-proposer'
import { nextRemovedPages, reconcileSitemapWithReviews } from '@/lib/content/sitemap-reconcile'
import { normalizeSitemapHierarchy, sitemapKey } from '@/lib/content/sitemap-hierarchy'
import { updateSessionWithCas } from '@/lib/session/schema-cas'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { toSitePath } from '@/lib/content/url-path'
import { directiveBadgesFor, pipelineTreatmentFor, type PageDirectiveBadge } from '@/lib/content/directive-pipeline'
import { normPath } from '@/lib/onboarding/directives'
import type { SessionSchema } from '@/types/session-schema'
import { asJson } from '@/lib/supabase/json-typed'
import { DESIGN_SYSTEM_REQUIRED_FOR_SITEMAP, isDesignSystemLocked } from '@/lib/content/brand-gate'
import { defaultMeta } from '@/lib/session/default-meta'

type SitemapPage = NonNullable<SessionSchema['proposed_sitemap']>[number]

export const runtime = 'nodejs'
// POST runs the research pipeline in after(); it budgets against
// RESEARCH_ROUTE_MAX_DURATION_MS and self-chains past it. Must match.
export const maxDuration = 300

const MAX_SITEMAP_PAGES = 200

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: _jobId } = await params
  const auth = await requireContentJobAccess(_jobId)
  if (auth instanceof NextResponse) return auth
  const { id } = await params
  const supabase = createServerClient()

  const { data: job, error } = await supabase
    .from('content_jobs')
    .select('session_id, phase, confirmed_sitemap, draft_sitemap')
    .eq('id', id)
    .single()

  if (error || !job) {
    return NextResponse.json({ error: 'Content job not found' }, { status: 404 })
  }

  const { data: session } = await supabase
    .from('sessions')
    .select('schema_data')
    .eq('id', job.session_id)
    .single()
  const schema = (session?.schema_data ?? {}) as SessionSchema

  // Operator-directive badges (Verbatim / Merged from / Added by instruction),
  // keyed by normalized path so the UI can match pages after a re-propose.
  const badgesFor = (pages: SitemapPage[]): Record<string, PageDirectiveBadge[]> => {
    const out: Record<string, PageDirectiveBadge[]> = {}
    for (const p of pages) {
      if (typeof p?.url !== 'string') continue
      const b = directiveBadgesFor(schema, p.url)
      if (b.length) out[normPath(p.url)] = b
    }
    return out
  }

  // In-progress edits (incl. edits after "unapprove sitemap") win while the job
  // is still at the sitemap step.
  const draft = job.phase <= 2 && Array.isArray(job.draft_sitemap) ? (job.draft_sitemap as SitemapPage[]) : null

  // Return confirmed sitemap if it exists, otherwise load proposed from session
  if (job.confirmed_sitemap && !draft) {
    const confirmedPages = job.confirmed_sitemap as SitemapPage[]
    return NextResponse.json({ pages: confirmedPages, confirmed: true, directiveBadges: badgesFor(confirmedPages) })
  }

  // In-progress edits win over the proposal. Both are reconciled at read time so
  // a service/industry dropped (or a page skipped) anywhere in onboarding after
  // the proposal was made never resurfaces here.
  const proposedKeys = new Set((schema.proposed_sitemap ?? []).map((p) => sitemapKey(p.url)))
  const operatorAdded = new Set((draft ?? []).map((p) => sitemapKey(p.url)).filter((k) => !proposedKeys.has(k)))
  const pages = reconcileSitemapWithReviews(schema, draft ?? schema.proposed_sitemap ?? [], operatorAdded)

  // Advisory content-readiness so the UI can warn (before confirm) that the
  // content-critical MBP fields are thin and the copy will come out generic.
  const readiness = assessContentReadiness(schema)

  return NextResponse.json({ pages, confirmed: false, draft: !!draft, readiness, directiveBadges: badgesFor(pages) })
}

// Validates, normalizes (clean root-relative URLs, parent-dictated nesting) and
// dedups posted pages. Shared by the draft save and the confirm.
function preparePages(rawPages: SitemapPage[] | undefined): SitemapPage[] | NextResponse {
  if (!Array.isArray(rawPages) || rawPages.length === 0) {
    return NextResponse.json({ error: 'At least one page is required' }, { status: 400 })
  }
  if (rawPages.length > MAX_SITEMAP_PAGES) {
    return NextResponse.json({ error: `A sitemap can have at most ${MAX_SITEMAP_PAGES} pages` }, { status: 400 })
  }
  for (const page of rawPages) {
    if (typeof page?.title !== 'string' || typeof page?.url !== 'string' || !page.title.trim() || !page.url.trim()) {
      return NextResponse.json({ error: 'All pages must have a title and URL' }, { status: 400 })
    }
    const optionalStrings = [page.parent, page.notes, page.movedFrom]
    if (optionalStrings.some((v) => v !== undefined && typeof v !== 'string')) {
      return NextResponse.json({ error: 'Page parent, notes and movedFrom must be text' }, { status: 400 })
    }
    if (page.title.length > 300 || page.url.length > 500 || [page.parent, page.movedFrom].some((v) => (v?.length ?? 0) > 500) || (page.notes?.length ?? 0) > 2000) {
      return NextResponse.json({ error: 'A page field is too long' }, { status: 400 })
    }
  }
  // Normalize every URL to a clean root-relative path FIRST, then dedup on the
  // normalized key. An absolute URL (/https://host/x) and its path (/x) hash to
  // different normUrl keys, so normalizing before dedup also collapses those.
  // This is the last chokepoint all confirmed-sitemap pages pass through, so it
  // guards the page-content filenames regardless of how a bad URL was entered.
  const normalizePage = (p: SitemapPage): SitemapPage => ({
    ...p,
    url: toSitePath(p.url) ?? p.url,
    ...(p.parent ? { parent: toSitePath(p.parent) ?? p.parent } : {}),
  })
  // Dedup by canonical URL before seeding. page_outlines has no unique
  // constraint on (content_job_id, page_url), so a duplicate URL (easy to
  // introduce when hand-editing the sitemap) would create duplicate outline
  // rows and make generateOutlineForPage's .single() research lookup throw.
  const seen = new Set<string>()
  const deduped = rawPages.map(normalizePage).filter((p) => {
    const key = normUrl(p.url)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return normalizeSitemapHierarchy(deduped)
}

// Remember pages the operator removed so a later "Regenerate with AI" or
// read-time reconcile can't bring them back.
async function recordRemovedPages(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  base: SitemapPage[],
  next: SitemapPage[],
): Promise<void> {
  await updateSessionWithCas(supabase, sessionId, (row) => {
    const schema = (row.schema_data ?? {}) as SessionSchema
    const prev = schema._meta?.removed_pages ?? []
    const removed = nextRemovedPages(prev, base, next)
    if (removed.length === prev.length && removed.every((u) => prev.includes(u))) return { skip: true, result: undefined }
    const meta = schema._meta ?? defaultMeta()
    return { update: { schema_data: asJson({ ...schema, _meta: { ...meta, removed_pages: removed } }) }, result: undefined }
  })
}

// Autosave the operator's in-progress edits without confirming: no phase change
// and no pipeline rows are touched.
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const auth = await requireContentJobAccess(id)
  if (auth instanceof NextResponse) return auth
  const body = await readJsonBody<{ pages?: SitemapPage[] }>(req)
  if (body instanceof NextResponse) return body
  const pages = preparePages(body.pages)
  if (pages instanceof NextResponse) return pages

  const supabase = createServerClient()
  const { data: job } = await supabase
    .from('content_jobs')
    .select('phase, session_id, confirmed_sitemap, draft_sitemap')
    .eq('id', id)
    .single()
  if (!job) return NextResponse.json({ error: 'Content job not found' }, { status: 404 })
  if (job.phase > 2) {
    return NextResponse.json({ error: 'The sitemap is already confirmed.' }, { status: 409 })
  }

  const { data: session } = await supabase.from('sessions').select('schema_data').eq('id', job.session_id).single()
  const schema = (session?.schema_data ?? {}) as SessionSchema
  const base = Array.isArray(job.draft_sitemap)
    ? (job.draft_sitemap as SitemapPage[])
    : Array.isArray(job.confirmed_sitemap)
      ? (job.confirmed_sitemap as SitemapPage[])
      : reconcileSitemapWithReviews(schema)

  const { error: saveErr } = await supabase
    .from('content_jobs')
    .update({ draft_sitemap: asJson(pages) })
    .eq('id', id)
    .lte('phase', 2)
  if (saveErr) return internalError('sitemap:draft', saveErr, "Couldn't save your sitemap edits")

  try {
    await recordRemovedPages(supabase, job.session_id, base, pages)
  } catch (err) {
    return internalError('sitemap:draft-removed', err, "Couldn't save your sitemap edits")
  }
  return NextResponse.json({ success: true, pages })
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: _jobId } = await params
  const authCheck = await requireContentJobAccess(_jobId)
  if (authCheck instanceof NextResponse) return authCheck
  const { id } = await params
  const body = await readJsonBody<{ pages?: SitemapPage[] }>(req)
  if (body instanceof NextResponse) return body
  const pages = preparePages(body.pages)
  if (pages instanceof NextResponse) return pages

  const supabase = createServerClient()

  // Confirm is only valid from the sitemap step (phase ≤ 2). A re-confirm while
  // the job is already in research/outlines/generation would wipe live pipeline
  // rows under a running worker — use "unapprove sitemap" to go back first.
  // The conditional update below doubles as the concurrency guard: two
  // simultaneous confirms both pass a read-check, but only one flips the job.
  const { data: jobRow } = await supabase
    .from('content_jobs')
    .select('phase, updated_at, palette, design_tokens, session_id, draft_sitemap')
    .eq('id', id)
    .single()
  if (!jobRow) return NextResponse.json({ error: 'Content job not found' }, { status: 404 })
  if (jobRow.phase > 2) {
    return NextResponse.json(
      { error: 'The sitemap is already confirmed. Unapprove it before confirming a new one.' },
      { status: 409 }
    )
  }
  // Hard gate: the Design System (palette + tokens) must be locked first, or the
  // job reaches packaging with no brand and ships the generic fallback look.
  if (!isDesignSystemLocked(jobRow)) {
    return NextResponse.json({ error: DESIGN_SYSTEM_REQUIRED_FOR_SITEMAP }, { status: 409 })
  }

  // Persist the confirmed sitemap first — the seeds depend on it being current.
  // Fenced on the updated_at we read: a concurrent confirm that already wrote
  // makes this match zero rows → 409 instead of a second, interleaved reseed.
  const { data: claimed, error: sitemapErr } = await supabase
    .from('content_jobs')
    .update({
      confirmed_sitemap: asJson(pages),
      draft_sitemap: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('updated_at', jobRow.updated_at)
    .select('id')
  if (sitemapErr) {
    return internalError('sitemap', sitemapErr, "Couldn't save the sitemap")
  }
  if (!claimed?.length) {
    return NextResponse.json({ error: 'Sitemap was confirmed concurrently — reload and try again.' }, { status: 409 })
  }

  // Clear any existing rows from a previous confirmation. Every delete must
  // succeed, or the reseed below would duplicate/collide with leftovers.
  const deletes = await Promise.all([
    supabase.from('research_results').delete().eq('content_job_id', id),
    supabase.from('page_outlines').delete().eq('content_job_id', id),
    supabase.from('generated_pages').delete().eq('content_job_id', id),
  ])
  const deleteErr = deletes.find((d) => d.error)?.error
  if (deleteErr) {
    console.error('[sitemap] Clearing previous pipeline rows failed:', deleteErr)
    return NextResponse.json({ error: 'Failed to clear previous pipeline rows; retry' }, { status: 500 })
  }

  // Seed research_results, page_outlines, generated_pages for each page.
  const seedRows = pages.map(p => ({
    content_job_id: id,
    page_url: p.url,
    page_title: p.title,
  }))
  // Operator directives (verbatim / merged pages) ride on the outline rows,
  // derived from the session's stored directives rather than the posted pages.
  const { data: sessionRow } = await supabase
    .from('sessions')
    .select('schema_data')
    .eq('id', jobRow.session_id)
    .maybeSingle()
  const sessionSchema = (sessionRow?.schema_data ?? {}) as SessionSchema
  // Non-fatal: the confirm stands even if the removal bookkeeping fails.
  const confirmBase = Array.isArray(jobRow.draft_sitemap)
    ? (jobRow.draft_sitemap as SitemapPage[])
    : reconcileSitemapWithReviews(sessionSchema)
  await recordRemovedPages(supabase, jobRow.session_id, confirmBase, pages).catch((err) =>
    console.warn('[sitemap] recording removed pages failed:', err instanceof Error ? err.message : err),
  )
  const outlineRows = seedRows.map(r => ({ ...r, ...pipelineTreatmentFor(sessionSchema, r.page_url) }))

  const [r1, r2, r3] = await Promise.all([
    supabase.from('research_results').insert(seedRows),
    supabase.from('page_outlines').insert(outlineRows),
    supabase.from('generated_pages').insert(seedRows),
  ])

  if (r1.error || r2.error || r3.error) {
    console.error('[sitemap] Seed errors:', r1.error, r2.error, r3.error)
    // 23505 = UNIQUE(content_job_id, page_url) (migration 076): a concurrent
    // confirm seeded the same pages. Conflict, not a server fault.
    if ([r1.error, r2.error, r3.error].some((e) => e?.code === '23505')) {
      return NextResponse.json(
        { error: 'Pipeline rows already exist for this sitemap (concurrent confirm) — reload.' },
        { status: 409 }
      )
    }
    // Don't advance phase if seeds failed — admin can retry without ending up
    // at phase 3 with nothing for the pipeline to process.
    return NextResponse.json(
      { error: 'Failed to seed pipeline rows; check server logs' },
      { status: 500 }
    )
  }

  // Seeds in place — now advance the phase.
  const { error: phaseErr } = await supabase
    .from('content_jobs')
    .update({ phase: 3, updated_at: new Date().toISOString() })
    .eq('id', id)
  if (phaseErr) {
    return internalError('sitemap:approve', phaseErr, "Couldn't approve the sitemap")
  }

  console.warn(`[content-job] phase 2→3 session=${id} pages=${pages.length}`)

  // Get the session_id for the research pipeline
  const { data: jobData } = await supabase
    .from('content_jobs')
    .select('session_id')
    .eq('id', id)
    .single()

  // Advisory content-readiness check: if the content-critical MBP fields are still
  // thin, the copy will come out generic. Surface it to the operator (non-blocking
  // — generation still proceeds) so a hollow profile is a visible warning rather
  // than a silent quality hit.
  let readiness: { ready: boolean; missing: string[] } = { ready: true, missing: [] }
  if (jobData) {
    const { data: sessionRow } = await supabase
      .from('sessions')
      .select('schema_data')
      .eq('id', jobData.session_id)
      .single()
    readiness = assessContentReadiness((sessionRow?.schema_data ?? {}) as SessionSchema)
    if (!readiness.ready) {
      console.warn(
        `[content-readiness] session=${jobData.session_id} thin before generation: ${readiness.missing.join('; ')}`
      )
    }
  }

  // after() runs post-response with Vercel's guarantee it completes within
  // maxDuration. Plain fire-and-forget gets terminated by Vercel once the
  // response leaves the function.
  if (jobData) {
    const sessionId = jobData.session_id
    after(async () => {
      try {
        await runResearchPipeline(id, pages, sessionId)
      } catch (err) {
        console.error('[Research] Pipeline failed:', err)
      }
    })
    after(() =>
      reviewContentForMbpImpact({
        sessionId,
        origin: 'sitemap_confirm',
        sourceRef: 'confirmed sitemap',
        changedText: pages.map(p => `${p.title} — ${p.url}`).join('\n'),
      }).catch(err => console.error('[mbp-impact] sitemap_confirm review failed:', err))
    )
  }

  return NextResponse.json({ success: true, pageCount: pages.length, readiness })
}
