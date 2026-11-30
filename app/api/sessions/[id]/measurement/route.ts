import { NextResponse } from 'next/server'
import { ZodError } from 'zod'
import { internalError } from '@/lib/api/errors'
import { requireOnboardingSessionAccess } from '@/lib/auth/access'
import { CHECKLIST_ITEMS, type ChecklistKey } from '@/lib/content/measurement-file'
import {
  loadMeasurement,
  measurementRepoState,
  pushMeasurementToRepo,
  saveMeasurementSettings,
  setChecklistItem,
} from '@/lib/content/measurement-settings'

export const runtime = 'nodejs'
export const maxDuration = 60

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface ChecklistPatchBody {
  key?: unknown
  done?: unknown
}

function zodMessage(err: ZodError): string {
  const issue = err.issues[0]
  const field = issue?.path.join('.')
  return field ? `${field}: ${issue.message}` : (issue?.message ?? 'Invalid settings')
}

async function gate(params: Promise<{ id: string }>) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Invalid session id' }, { status: 400 })
  const auth = await requireOnboardingSessionAccess(id)
  if (auth instanceof NextResponse) return auth
  return { id, user: auth.user }
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gate(params)
  if (g instanceof NextResponse) return g
  try {
    const m = await loadMeasurement(g.id)
    return NextResponse.json({ ...m, repoState: await measurementRepoState(m) })
  } catch (err) {
    return internalError('measurement:get', err, "Couldn't load measurement settings")
  }
}

// Save the settings and, once the client has a site repo, push
// content/measurement.json to its draft branch (it goes live with the next
// Publish). A later package deploy never overwrites it (it doesn't ship one).
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gate(params)
  if (g instanceof NextResponse) return g
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  let settings
  try {
    settings = await saveMeasurementSettings(g.id, body, g.user.id)
  } catch (err) {
    if (err instanceof ZodError) return NextResponse.json({ error: zodMessage(err) }, { status: 400 })
    return internalError('measurement:put', err, "Couldn't save measurement settings")
  }

  const m = await loadMeasurement(g.id).catch(() => null)
  let pushed = false
  let pushError: string | undefined
  if (m?.githubRepo) {
    try {
      await pushMeasurementToRepo({
        githubRepo: m.githubRepo,
        settings,
        actor: { name: g.user.name, email: g.user.email },
      })
      pushed = true
    } catch (err) {
      console.error('[measurement] repo push failed:', err)
      pushError = "Saved, but pushing to the site's draft failed. Save again to retry."
    }
  }
  return NextResponse.json({
    settings,
    published: m?.published ?? false,
    pushed,
    pushError,
    repoState: m ? await measurementRepoState(m) : 'unknown',
  })
}

// Tick / untick one day-zero checklist item.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const g = await gate(params)
  if (g instanceof NextResponse) return g
  let body: ChecklistPatchBody
  try {
    body = (await req.json()) as ChecklistPatchBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const key = CHECKLIST_ITEMS.find((i) => i.key === body.key)?.key
  if (!key || typeof body.done !== 'boolean') {
    return NextResponse.json({ error: 'Expected { key, done }' }, { status: 400 })
  }
  try {
    const checklist = await setChecklistItem(g.id, key as ChecklistKey, body.done, g.user.email ?? null)
    return NextResponse.json({ checklist })
  } catch (err) {
    return internalError('measurement:patch', err, "Couldn't update the checklist")
  }
}
