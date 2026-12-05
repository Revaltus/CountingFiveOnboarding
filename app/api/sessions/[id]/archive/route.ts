import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { createServerClient } from '@/lib/supabase/server'
import { requireAdminUser } from '@/lib/auth/access'
import { findLiveDomainConflict, restoredStatus } from '@/lib/admin/session-restore'

// Soft-archive toggle. Archived sessions keep all data but drop out of the
// default dashboard list and the inactivity-reminder cron (status filter).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminUser()
  if (auth instanceof NextResponse) return auth

  const { id } = await params
  let body: { archived?: boolean }
  try {
    body = (await req.json()) as { archived?: boolean }
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  if (typeof body.archived !== 'boolean') {
    return NextResponse.json({ error: 'archived (boolean) required' }, { status: 400 })
  }

  const supabase = createServerClient()
  const { data: session } = await supabase
    .from('sessions')
    .select('id, status, current_phase, website_url')
    .eq('id', id)
    .single()
  if (!session) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Restore derives status from phase; approved state can't be derived, so
  // restores land on completed and the admin re-approves if needed.
  const status = body.archived ? 'archived' : restoredStatus(session.current_phase)

  // Block a restore that would put two live sessions on the same domain (a
  // newer session may have been started after this one was archived).
  if (!body.archived) {
    const { data: others } = await supabase
      .from('sessions')
      .select('id, website_url, status')
      .neq('status', 'archived')
      .neq('id', id)
    const conflict = findLiveDomainConflict(session, others ?? [])
    if (conflict) {
      return NextResponse.json(
        {
          error: `Can't restore: another active session already exists for ${conflict.website_url}. Archive that one first.`,
          existingSessionId: conflict.id,
        },
        { status: 409 },
      )
    }
  }

  const { error } = await supabase.from('sessions').update({ status }).eq('id', id)
  if (error) return internalError('sessions:archive', error, "Couldn't update the session status")
  return NextResponse.json({ success: true, status })
}
