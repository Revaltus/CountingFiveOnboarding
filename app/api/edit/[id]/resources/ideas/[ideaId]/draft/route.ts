import { after, NextResponse } from 'next/server'
import { resolveEditContext } from '../../../../_helpers'
import { createServerClient } from '@/lib/supabase/server'
import { generateResourceDraft } from '@/lib/content/resource-draft-generator'
import { checkBrandFit, OFF_BRAND_MARKER } from '@/lib/content/brand-fit'
import { CONTENT_TYPES, asContentType, hasCaseStudyData } from '@/lib/content/content-types'
import { RESERVE_MS } from '@/lib/content/generation-budget'
import type { SessionSchema } from '@/types/session-schema'
import { UUID_RE } from '@/lib/validation/uuid'

export const runtime = 'nodejs'
// The detached draft (after()) shares this budget: draft + JSON retry + anti-slop
// regeneration + social + commit. 300s could not fit that worst case, so the
// function was killed with the idea stuck 'running'. Keep in sync with
// DRAFT_ROUTE_MAX_DURATION_MS below.
export const maxDuration = 600
const DRAFT_ROUTE_MAX_DURATION_MS = 600_000

const MAX_NOTES_LENGTH = 500

interface DraftBody {
  notes?: string
  overrideBrandFit?: boolean
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; ideaId: string }> }
) {
  // The invocation's work deadline; the draft's model calls are clipped to it.
  const deadlineAt = Date.now() + DRAFT_ROUTE_MAX_DURATION_MS - RESERVE_MS
  const { id, ideaId } = await params
  const ctx = await resolveEditContext(id)
  if (ctx instanceof NextResponse) return ctx
  // Drafting writes generated content to the draft branch — a content-job
  // (re)generation op. Per CLAUDE.md rule 6 this is manager-only; editors and
  // Site Owners get draft access via resolveEditContext but are excluded here
  // (mirrors the predicate in requireContentJobAccess).
  if (!ctx.user.isAdmin && !ctx.user.capabilities.includes('manager')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!UUID_RE.test(ideaId)) {
    return NextResponse.json({ error: 'Invalid idea id' }, { status: 400 })
  }

  let notes: string | undefined
  let overrideBrandFit = false
  try {
    const body = (await req.json()) as DraftBody
    if (body && typeof body.notes === 'string' && body.notes.trim()) {
      if (body.notes.trim().length > MAX_NOTES_LENGTH) {
        return NextResponse.json(
          { error: `Notes must be ${MAX_NOTES_LENGTH} characters or fewer` },
          { status: 400 }
        )
      }
      notes = body.notes.trim()
    }
    overrideBrandFit = body?.overrideBrandFit === true
  } catch {
    // No body — draft without notes.
  }

  const supabase = createServerClient()
  const { data: idea } = await supabase
    .from('resource_ideas')
    .select('id, status, draft_status, content_type')
    .eq('id', ideaId)
    .eq('content_job_id', ctx.jobId)
    .single()
  if (!idea) {
    return NextResponse.json({ error: 'Idea not found' }, { status: 404 })
  }
  if (idea.status === 'dismissed') {
    return NextResponse.json({ error: 'Idea is dismissed' }, { status: 409 })
  }
  // Defense in depth over the SQL lock inside generateResourceDraft.
  if (idea.draft_status === 'running') {
    return NextResponse.json({ error: 'Draft already in progress' }, { status: 409 })
  }

  // Case-study data gate: block before triggering the detached worker so the
  // operator gets instant feedback to supply the client story via notes. The
  // drafter re-checks this as a backstop (batch runs bypass this route).
  if (CONTENT_TYPES[asContentType(idea.content_type)].requiresCaseData) {
    const { data: session } = await supabase
      .from('sessions')
      .select('schema_data')
      .eq('id', ctx.sessionId)
      .single()
    const schema = (session?.schema_data ?? {}) as SessionSchema
    if (!hasCaseStudyData(schema, notes ?? null)) {
      return NextResponse.json(
        {
          error:
            'This case study needs client details. Add the client, challenge, actions, and results in the notes below — or add a client success story to the MBP.',
          needsCaseData: true,
        },
        { status: 422 }
      )
    }
  }

  // Brand-fit gate on writer notes — the other place an admin can pull the
  // engine off the documented voice. Conflicts block (409) until overridden.
  if (notes && !overrideBrandFit) {
    const { data: session } = await supabase
      .from('sessions')
      .select('schema_data')
      .eq('id', ctx.sessionId)
      .single()
    const fit = await checkBrandFit({
      text: notes,
      schema: (session?.schema_data ?? {}) as SessionSchema,
      contentJobId: ctx.jobId,
      sessionId: ctx.sessionId,
    })
    if (fit.fit === 'off-brand') {
      return NextResponse.json({ brandFit: fit }, { status: 409 })
    }
  }

  // Persist notes for the detached worker. An approved off-brand direction
  // is recorded as a marker line the drafting prompt understands.
  const storedNotes = notes
    ? overrideBrandFit
      ? `${OFF_BRAND_MARKER}\n${notes}`
      : notes
    : null

  // Drafting implies approval — record it so the lifecycle reads correctly
  // even if the admin skipped the explicit Approve step.
  await supabase
    .from('resource_ideas')
    .update({
      ...(idea.status === 'suggested' ? { status: 'approved' as const } : {}),
      draft_notes: storedNotes,
      updated_at: new Date().toISOString(),
    })
    .eq('id', ideaId)

  after(async () => {
    try {
      await generateResourceDraft(ideaId, { force: true, deadlineAt })
    } catch (err) {
      console.error('[resource-draft] Trigger failed:', err)
    }
  })

  return NextResponse.json({ success: true })
}
