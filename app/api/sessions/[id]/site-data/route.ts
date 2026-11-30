import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { serviceAccountEmail } from '@/lib/site-data/google-auth'
import { getConnection, loadBaselines } from '@/lib/site-data/store'
import { summarizeBaseline } from '@/lib/site-data/summary'
import { gateSiteData } from './_gate'

export const runtime = 'nodejs'

// Connection status + baseline headline summaries (never the raw snapshots).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gateSiteData(params)
  if (g instanceof NextResponse) return g
  try {
    const [connection, baselines] = await Promise.all([getConnection(g.id), loadBaselines(g.id)])
    return NextResponse.json({
      serviceAccountEmail: serviceAccountEmail(),
      connection,
      baselines: baselines.map(summarizeBaseline),
    })
  } catch (err) {
    return internalError('site-data:get', err, "Couldn't load the data connection")
  }
}
