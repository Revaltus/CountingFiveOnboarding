import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { createServerClient } from '@/lib/supabase/server'
import { UUID_RE } from '@/lib/validation/uuid'

// Force-clears the `processing` lock so a rep can recover a chat that got stuck
// on a mid-stream failure the callbacks couldn't unlock (e.g. a hard function
// kill). The in-request stale reclaim (3 min) and the streamText onError handler
// cover most cases; this is the manual escape hatch surfaced in the chat UI.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid sessionId' }, { status: 400 })
  }

  const auth = await requireOnboardingSessionAccess(id)
  if (auth instanceof NextResponse) return auth

  const supabase = createServerClient()

  const { error: writeErr } = await supabase
    .from('sessions')
    .update({ processing: false })
    .eq('id', id)

  if (writeErr) {
    return internalError('unstick', writeErr, 'Update failed')
  }

  console.warn(`[unstick] session=${id} cleared_by=${auth.user.id}`)

  return NextResponse.json({ ok: true })
}
