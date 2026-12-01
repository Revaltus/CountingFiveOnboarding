import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { resolveEditContext } from '../../../_helpers'
import { createServerClient } from '@/lib/supabase/server'
import { UUID_RE } from '@/lib/validation/uuid'

export const runtime = 'nodejs'

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string; genId: string }> }
) {
  const { id, genId } = await params
  const ctx = await resolveEditContext(id)
  if (ctx instanceof NextResponse) return ctx
  if (!UUID_RE.test(genId)) {
    return NextResponse.json({ error: 'Invalid generation id' }, { status: 400 })
  }

  const supabase = createServerClient()
  // Scope to this job so a generation from another session can't be deleted.
  const { error } = await supabase
    .from('oneoff_generations')
    .delete()
    .eq('id', genId)
    .eq('content_job_id', ctx.jobId)
  if (error) {
    return internalError('oneoff:delete', error, "Couldn't delete the generation")
  }
  return NextResponse.json({ success: true })
}
