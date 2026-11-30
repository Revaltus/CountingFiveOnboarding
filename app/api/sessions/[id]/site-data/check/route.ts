import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { runAccessCheck } from '@/lib/site-data/check'
import { getConnection } from '@/lib/site-data/store'
import { gateSiteData } from '../_gate'

export const runtime = 'nodejs'
export const maxDuration = 60

// Discovery only: which properties the service account / Bing account can read.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gateSiteData(params)
  if (g instanceof NextResponse) return g
  try {
    await runAccessCheck(g.id)
    return NextResponse.json({ connection: await getConnection(g.id) })
  } catch (err) {
    return internalError('site-data:check', err, "Couldn't check access")
  }
}
