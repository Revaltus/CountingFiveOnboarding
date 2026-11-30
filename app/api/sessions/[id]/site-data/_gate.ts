import { NextResponse } from 'next/server'
import { requireOnboardingSessionAccess, type CurrentUser } from '@/lib/auth/access'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** UUID check, then admins + managers assigned to the client. */
export async function gateSiteData(params: Promise<{ id: string }>): Promise<{ id: string; user: CurrentUser } | NextResponse> {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid session id' }, { status: 400 })
  const auth = await requireOnboardingSessionAccess(id)
  if (auth instanceof NextResponse) return auth
  return { id, user: auth.user }
}
