import { createServerClient } from '@/lib/supabase/server'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { NextResponse } from 'next/server'
import { UUID_RE } from '@/lib/validation/uuid'

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid session ID' }, { status: 400 })
  }

  // Polled by the rep-facing ChatInterface (admin onboarding page only) — gate
  // it like every other session-scoped route rather than leaving it open.
  const auth = await requireOnboardingSessionAccess(id)
  if (auth instanceof NextResponse) return auth

  const supabase = createServerClient()

  const { data, error } = await supabase
    .from('sessions')
    .select('current_phase, status')
    .eq('id', id)
    .single()

  if (error || !data) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 })
  }

  return NextResponse.json({ phase: data.current_phase, status: data.status })
}
