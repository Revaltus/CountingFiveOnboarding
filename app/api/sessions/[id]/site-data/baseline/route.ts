import { after, NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { pendingSources, runBaseline } from '@/lib/site-data/run-baseline'
import { baselineSources, claimBaseline, ensureConnection, MAX_BASELINE_ATTEMPTS } from '@/lib/site-data/store'
import { gateSiteData } from '../_gate'

export const runtime = 'nodejs'
export const maxDuration = 300

// Capture the immutable pre-launch baseline for every connected source that
// doesn't have one yet. Atomic claim; the pull runs in after().
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gateSiteData(params)
  if (g instanceof NextResponse) return g
  try {
    const row = await ensureConnection(g.id)
    if (pendingSources(row, await baselineSources(g.id)).length === 0) {
      return NextResponse.json(
        { error: 'Nothing to capture: every connected source already has a baseline. Check access first if a source was just connected.' },
        { status: 409 }
      )
    }
    const claim = await claimBaseline(g.id)
    if (!claim.claimed) {
      if (claim.reason === 'attempts') {
        return NextResponse.json({ error: `The baseline failed ${MAX_BASELINE_ATTEMPTS} times. Check access and the server logs.` }, { status: 409 })
      }
      return NextResponse.json({ status: 'skipped' })
    }
    after(() => runBaseline(g.id, claim.row))
    return NextResponse.json({ status: 'started' })
  } catch (err) {
    return internalError('site-data:baseline', err, "Couldn't start the baseline")
  }
}
