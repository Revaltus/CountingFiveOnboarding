import { after, NextResponse } from 'next/server'
import { isCronBearer } from '@/lib/auth/cron-bearer'
import { captureMissingMonths } from '@/lib/site-data/run-monthly'
import { gateSiteData } from '../_gate'

export const runtime = 'nodejs'
export const maxDuration = 300

// Leaves ~30s of maxDuration for the last in-flight month + releasing the claim.
const CAPTURE_BUDGET_MS = 260_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Capture every missing complete month for this client (resumable; the daily
// cron calls it too). Dual path: the cron's bearer, or staff with access.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let id: string
  if (isCronBearer(req)) {
    id = (await params).id
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid session id' }, { status: 400 })
  } else {
    const g = await gateSiteData(params)
    if (g instanceof NextResponse) return g
    id = g.id
  }
  const deadline = Date.now() + CAPTURE_BUDGET_MS
  after(async () => {
    try {
      const r = await captureMissingMonths(id, { deadline })
      if (r.failed.length) console.warn(`[site-data] monthly capture for ${id}: failed ${r.failed.join(', ')}`)
    } catch (err) {
      console.error(`[site-data] monthly capture crashed for ${id}:`, err instanceof Error ? err.message : err)
    }
  })
  return NextResponse.json({ status: 'started' }, { status: 202 })
}
