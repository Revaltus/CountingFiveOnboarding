import { NextResponse } from 'next/server'
import { internalError } from '@/lib/api/errors'
import { serviceAccountEmail } from '@/lib/site-data/google-auth'
import { coverageOf, ensureConnection, getConnection, loadBaselines, monthlyKeys, updateConnection } from '@/lib/site-data/store'
import { summarizeBaseline } from '@/lib/site-data/summary'
import { gateSiteData } from './_gate'

export const runtime = 'nodejs'

// Connection status + baseline headline summaries + months captured (never the raw snapshots).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gateSiteData(params)
  if (g instanceof NextResponse) return g
  try {
    const [connection, baselines, keys] = await Promise.all([getConnection(g.id), loadBaselines(g.id), monthlyKeys(g.id)])
    return NextResponse.json({
      serviceAccountEmail: serviceAccountEmail(),
      connection,
      baselines: baselines.map(summarizeBaseline),
      months: coverageOf(keys),
    })
  } catch (err) {
    return internalError('site-data:get', err, "Couldn't load the data connection")
  }
}

interface PatchBody {
  launchDate: string | null
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function parsePatch(raw: unknown): PatchBody | null {
  if (!raw || typeof raw !== 'object' || !('launchDate' in raw)) return null
  const v = (raw as { launchDate: unknown }).launchDate
  if (v === null) return { launchDate: null }
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return null
  return { launchDate: v }
}

// Set (or clear) the launch date: the DNS cutover the Results baseline is measured against.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gateSiteData(params)
  if (g instanceof NextResponse) return g
  const body = parsePatch(await req.json().catch(() => null))
  if (!body) return NextResponse.json({ error: 'launchDate must be YYYY-MM-DD or null' }, { status: 400 })
  try {
    await ensureConnection(g.id)
    await updateConnection(g.id, { launch_date: body.launchDate })
    return NextResponse.json({ launchDate: body.launchDate })
  } catch (err) {
    return internalError('site-data:patch', err, "Couldn't save the launch date")
  }
}
