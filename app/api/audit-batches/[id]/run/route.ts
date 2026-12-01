import { after, NextResponse } from 'next/server'
import { requireAuditBatchAccess } from '@/lib/auth/access'
import { createServerClient } from '@/lib/supabase/server'
import { runAuditBatch } from '@/lib/audit/batch-runner'
import { isCronBearer } from '@/lib/auth/cron-bearer'
import { UUID_RE } from '@/lib/validation/uuid'

export const runtime = 'nodejs'
export const maxDuration = 600

// Re-entrypoint for the runner's self-chain, the cron resume, and manual
// retries. Two auth paths, mirroring app/api/blog-batches/[id]/generate:
//   1. Bearer CRON_SECRET — runAuditBatch chaining itself across invocations.
//   2. Admin session — a human retrying from the UI.
// An empty CRON_SECRET disables path 1; it never becomes a bypass because the
// request then falls through to the admin gate.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const isInternalChain = isCronBearer(req)

  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid batch id' }, { status: 400 })

  if (!isInternalChain) {
    const auth = await requireAuditBatchAccess(id)
    if (auth instanceof NextResponse) return auth
  }

  const supabase = createServerClient()
  const { data: batch } = await supabase.from('audit_batches').select('id').eq('id', id).single()
  if (!batch) return NextResponse.json({ error: 'Batch not found' }, { status: 404 })

  after(async () => {
    try {
      await runAuditBatch(id)
    } catch (err) {
      console.error('[audit-batch] Trigger failed:', err)
    }
  })

  return NextResponse.json({ success: true, chained: isInternalChain })
}
