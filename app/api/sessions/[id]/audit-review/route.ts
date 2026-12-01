import { NextResponse, after } from 'next/server'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { createServerClient } from '@/lib/supabase/server'
import { asJson } from '@/lib/supabase/json-typed'
import { readJsonBody } from '@/app/api/_json'
import { applyNicheReview } from '@/lib/agent/niche-review'
import { applyServiceReview, type ServiceTreatment } from '@/lib/agent/service-review'
import { applySubCategoryReview } from '@/lib/agent/subcategory-review'
import { applyGeoReview } from '@/lib/agent/geo-review'
import { applyTeamReview } from '@/lib/agent/team-review'
import { refreshPhase4Gaps } from '@/lib/agent/gap-tiering'
import { reconcileSitemapWithReviews } from '@/lib/content/sitemap-reconcile'
import { applyDirectives, offeringTreatments } from '@/lib/agent/directive-review'
import {
  crawledPages,
  isVerbatimSubstring,
  notesWithoutDirectives,
  resolveDirectiveStatus,
} from '@/lib/onboarding/directives'
import { readSnapshot } from '@/lib/onboarding/page-snapshot'
import { applyNotesExtraction } from '@/lib/session-draft/apply-notes-extraction'
import type { OperatorDirective, SessionSchema } from '@/types/session-schema'
import {
  coerceDirectives,
  coerceGeo,
  coerceSubTreatments,
  coerceTeam,
  coerceTreatments,
  MAX_NOTES,
  type AuditReviewBody,
} from '@/lib/onboarding/audit-review-payload'
import type { GapItem } from '@/types/gap-item'
import { updateSessionWithCas, SessionNotFoundError, type CasSessionUpdate } from '@/lib/session/schema-cas'
import { UUID_RE } from '@/lib/validation/uuid'
import { defaultMeta } from '@/lib/session/default-meta'

// A verbatim passage is only trusted when it is still an exact substring of the
// stored snapshot — the client could otherwise post altered "verbatim" text.
async function verifyVerbatimPassages(
  supabase: ReturnType<typeof createServerClient>,
  sessionId: string,
  directives: OperatorDirective[],
): Promise<void> {
  await Promise.all(
    directives.map(async (d) => {
      if (d.kind !== 'verbatim_content' || !d.verbatimText) return
      const source = d.snapshot ? await readSnapshot(supabase, sessionId, d.snapshot.path) : null
      if (!source || !isVerbatimSubstring(d.verbatimText, source)) delete d.verbatimText
    }),
  )
}

// The consolidated Audit Review submit. One atomic read → apply every review
// helper in memory → single write, so the four *_review markers + team + notes
// never race on the same JSONB blob (which they would if the UI posted the four
// legacy *-reviewed routes separately). Also flips notes_extracted_at so the
// onboarding stage machine advances to the MBP Review step. Idempotent.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid sessionId' }, { status: 400 })
  }

  const auth = await requireOnboardingSessionAccess(id)
  if (auth instanceof NextResponse) return auth

  const body = await readJsonBody<AuditReviewBody>(req)
  if (body instanceof NextResponse) return body

  const nicheTreatments = coerceTreatments(body.niches)
  const serviceTreatments = coerceTreatments(body.services) as ServiceTreatment[]
  const subTreatments = coerceSubTreatments(body.subcategories)
  const geo = coerceGeo(body.geo)
  const team = coerceTeam(body.team)
  const callNotes = typeof body.callNotes === 'string' ? body.callNotes.slice(0, MAX_NOTES) : null
  const directivesSent = body.directives !== undefined
  const directives = coerceDirectives(body.directives, id)

  const supabase = createServerClient()
  const { data: prior } = await supabase.from('sessions').select('call_notes').eq('id', id).maybeSingle()
  const notesChanged = callNotes !== null && callNotes.trim() !== (prior?.call_notes ?? '').trim()
  await verifyVerbatimPassages(supabase, id, directives)
  let schema: SessionSchema
  try {
    schema = await updateSessionWithCas(supabase, id, row => {
      let schema = (row.schema_data as SessionSchema | null) ?? {}
      let gaps = (row.gap_list as GapItem[] | null) ?? []
      const now = new Date().toISOString()
      const by = auth.user.id

      // Status is never trusted from the client: re-resolve against this row's
      // real crawled pages and team. A resubmit without a directives field keeps
      // the stored ones.
      const pages = crawledPages(schema)
      const teamNames = (schema.team ?? []).filter((m) => m?.name).map((m) => m.name)
      let active: OperatorDirective[] = directivesSent
        ? directives.map((d) => ({ ...d, createdBy: d.createdBy ?? by, status: resolveDirectiveStatus(d, pages, teamNames) }))
        : (schema.operator_directives ?? [])
      const offerings = offeringTreatments(active)

      // Niches: treatments carry page/block/exclude + origin; add = every non-excluded
      // name (applyNicheReview's add loop dedups names already in the array).
      const allNiches = [...nicheTreatments, ...offerings.niches]
      const allServices = [...serviceTreatments, ...offerings.services]
      const nicheAdd = allNiches.filter((t) => t.pageTreatment !== 'exclude').map((t) => t.name)
      ;({ schema, gaps } = applyNicheReview(schema, gaps, { treatments: allNiches, add: nicheAdd }, now, by))

      const serviceAdd = allServices.filter((t) => t.pageTreatment !== 'exclude').map((t) => t.name)
      ;({ schema, gaps } = applyServiceReview(schema, gaps, { treatments: allServices, add: serviceAdd }, now, by))

      // Sub-services after niches (applySubCategoryReview skips dropped niches).
      ;({ schema, gaps } = applySubCategoryReview(schema, gaps, { treatments: subTreatments }, now, by))

      if (geo) schema = applyGeoReview(schema, geo, now, by)
      // A resubmit without a team section leaves the earlier team decision intact.
      if (body.team !== undefined) schema = applyTeamReview(schema, team, now, by)

      // After team review, so a verbatim bio lands on the kept member record —
      // and re-resolved against the post-review team, so a bio for someone this
      // same submit added resolves instead of being dropped as "unclear".
      if (directivesSent) {
        const postTeam = (schema.team ?? []).filter((m) => m?.name).map((m) => m.name)
        active = active.map((d) => ({ ...d, status: resolveDirectiveStatus(d, pages, postTeam) }))
      }
      ;({ schema, gaps } = applyDirectives(schema, gaps, active))
      // Pages for anything just excluded, made a block, or dropped leave the
      // proposed sitemap now, not at the content step.
      schema = { ...schema, proposed_sitemap: reconcileSitemapWithReviews(schema) }

      // Add Phase-4 gaps for any niche/service this review added (gaps are otherwise
      // only computed at session creation), then tier by page treatment: a
      // content-block item is a section, not a page, so its deep page-only gaps are
      // dropped to keep the downstream Q&A focused.
      gaps = refreshPhase4Gaps(schema, gaps)

      // Umbrella marker (convenience — the individual *_review markers are the gates).
      schema._meta = {
        ...(schema._meta ?? defaultMeta()),
        audit_review: { reviewedAt: now, reviewedBy: by },
      }
      delete schema._meta.audit_review_draft

      const update: CasSessionUpdate = {
        schema_data: asJson(schema),
        gap_list: asJson(gaps),
        notes_extracted_at: now,
      }
      if (callNotes !== null) update.call_notes = callNotes
      return { update, result: schema }
    })
  } catch (err) {
    if (err instanceof SessionNotFoundError) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    }
    console.error('[audit-review] write failed:', err)
    return NextResponse.json({ error: 'Update failed' }, { status: 500 })
  }

  // Notes → MBP facts, minus the sentences already captured as instructions.
  // Background so the submit stays fast; blank-fill only, so it never clobbers.
  const factNotes = notesChanged ? notesWithoutDirectives(callNotes ?? '', schema.operator_directives ?? []) : ''
  if (factNotes) {
    // Scheduling is guarded so a hook failure can never fail the saved review.
    try {
      after(async () => {
        try {
          await applyNotesExtraction(supabase, id, factNotes, {
            task: 'onboarding',
            stage: 'mbp',
            sessionId: id,
            createdBy: auth.user.id,
          })
        } catch (err) {
          console.error('[audit-review] notes extraction failed:', err)
        }
      })
    } catch (err) {
      console.warn('[audit-review] could not schedule notes extraction:', err)
    }
  }

  return NextResponse.json({
    success: true,
    markers: {
      niche_review: schema._meta?.niche_review,
      services_review: schema._meta?.services_review,
      subcategories_review: schema._meta?.subcategories_review,
      geo_review: schema._meta?.geo_review,
      team_review: schema._meta?.team_review,
    },
    directives: schema.operator_directives ?? [],
  })
}
