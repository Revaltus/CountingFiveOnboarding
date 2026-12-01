import { NextResponse } from 'next/server'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { createServerClient } from '@/lib/supabase/server'
import { asJson } from '@/lib/supabase/json-typed'
import { readJsonBody } from '@/app/api/_json'
import { internalError } from '@/lib/api/errors'
import { coerceAuditReviewDraft, type AuditReviewBody } from '@/lib/onboarding/audit-review-payload'
import { updateSessionWithCas, SessionNotFoundError } from '@/lib/session/schema-cas'
import type { SessionSchema } from '@/types/session-schema'
import { UUID_RE } from '@/lib/validation/uuid'
import { defaultMeta } from '@/lib/session/default-meta'

// Autosaves the operator's unsubmitted Audit Review decisions so a refresh or
// navigating away doesn't lose them. Writes only _meta.audit_review_draft; the
// decisions take effect when the review is submitted (POST ../audit-review).
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid sessionId' }, { status: 400 })

  const auth = await requireOnboardingSessionAccess(id)
  if (auth instanceof NextResponse) return auth

  const body = await readJsonBody<AuditReviewBody & { basedOn?: unknown }>(req)
  if (body instanceof NextResponse) return body
  const draft = coerceAuditReviewDraft(body, id, new Date().toISOString())
  // The review submit the client loaded against (null = never submitted). A
  // late autosave from before a newer submit must not resurrect a stale draft.
  const basedOn = typeof body.basedOn === 'string' ? body.basedOn : null

  try {
    await updateSessionWithCas(createServerClient(), id, (row) => {
      const schema = (row.schema_data as SessionSchema | null) ?? {}
      if ((schema._meta?.audit_review?.reviewedAt ?? null) !== basedOn) return { skip: true, result: null }
      const meta = schema._meta ?? defaultMeta()
      return {
        update: { schema_data: asJson({ ...schema, _meta: { ...meta, audit_review_draft: draft } }) },
        result: null,
      }
    })
  } catch (err) {
    if (err instanceof SessionNotFoundError) return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    return internalError('audit-review:draft', err, "Couldn't save your review progress")
  }
  return NextResponse.json({ success: true, savedAt: draft.savedAt })
}
