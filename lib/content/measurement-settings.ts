// Per-client Measurement setup storage (site_measurement_settings, mig 088) and
// the push of its public subset to the client repo (content/measurement.json).
// Service-role reads/writes: callers MUST gate with requireOnboardingSessionAccess.
import { createServerClient } from '@/lib/supabase/server'
import { asJson } from '@/lib/supabase/json-typed'
import {
  DRAFT_BRANCH,
  MAIN_BRANCH,
  FileNotFoundError,
  ensureDraftBranch,
  readFile,
  writeFile,
} from '@/lib/github/repo-files'
import {
  CHECKLIST_ITEMS,
  MEASUREMENT_PATH,
  MeasurementSettingsSchema,
  buildRepoMeasurementFile,
  newIndexNowKey,
  type ChecklistKey,
  type ChecklistState,
  type MeasurementSettings,
} from './measurement-file'

export type RepoSyncState = 'no-repo' | 'in-sync' | 'pending-publish' | 'out-of-sync' | 'unknown'

export interface LoadedMeasurement {
  settings: MeasurementSettings
  checklist: ChecklistState
  exists: boolean
  githubRepo: string | null
  published: boolean
}

const CHECKLIST_KEYS = new Set<string>(CHECKLIST_ITEMS.map((i) => i.key))

function parseStoredSettings(raw: unknown): MeasurementSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const parsed = MeasurementSettingsSchema.safeParse(obj)
  const base = parsed.success ? parsed.data : MeasurementSettingsSchema.parse({})
  const key = typeof obj.indexNowKey === 'string' && /^[a-f0-9]{32}$/.test(obj.indexNowKey) ? obj.indexNowKey : ''
  return { ...base, indexNowKey: key }
}

function parseChecklist(raw: unknown): ChecklistState {
  const out: ChecklistState = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!CHECKLIST_KEYS.has(k) || !v || typeof v !== 'object') continue
    const { at, by } = v as { at?: unknown; by?: unknown }
    if (typeof at === 'string') out[k as ChecklistKey] = { at, by: typeof by === 'string' ? by : null }
  }
  return out
}

async function loadJob(sessionId: string): Promise<{ githubRepo: string | null; published: boolean }> {
  const supabase = createServerClient()
  const { data: job } = await supabase
    .from('content_jobs')
    .select('github_repo, phase')
    .eq('session_id', sessionId)
    .maybeSingle()
  const githubRepo = job?.github_repo ?? null
  return { githubRepo, published: !!githubRepo && (job?.phase ?? 0) >= 6 }
}

export async function loadMeasurement(sessionId: string): Promise<LoadedMeasurement> {
  const supabase = createServerClient()
  const [{ data, error }, job] = await Promise.all([
    supabase
      .from('site_measurement_settings')
      .select('settings, checklist')
      .eq('session_id', sessionId)
      .maybeSingle(),
    loadJob(sessionId),
  ])
  if (error) throw new Error(error.message)
  return {
    settings: parseStoredSettings(data?.settings),
    checklist: parseChecklist(data?.checklist),
    exists: !!data,
    ...job,
  }
}

// Validates (throws ZodError on bad input); keeps the existing IndexNow key or
// mints one on first save. Only the `settings` column is written.
export async function saveMeasurementSettings(
  sessionId: string,
  input: unknown,
  userId: string
): Promise<MeasurementSettings> {
  const parsed = MeasurementSettingsSchema.parse(input)
  const current = await loadMeasurement(sessionId)
  const settings: MeasurementSettings = { ...parsed, indexNowKey: current.settings.indexNowKey || newIndexNowKey() }
  const supabase = createServerClient()
  const { error } = await supabase.from('site_measurement_settings').upsert(
    {
      session_id: sessionId,
      settings: asJson(settings),
      updated_by: userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'session_id' }
  )
  if (error) throw new Error(error.message)
  return settings
}

export async function setChecklistItem(
  sessionId: string,
  key: ChecklistKey,
  done: boolean,
  userEmail: string | null
): Promise<ChecklistState> {
  const current = await loadMeasurement(sessionId)
  const checklist: ChecklistState = { ...current.checklist }
  if (done) checklist[key] = { at: new Date().toISOString(), by: userEmail }
  else delete checklist[key]
  const supabase = createServerClient()
  const { error } = await supabase.from('site_measurement_settings').upsert(
    {
      session_id: sessionId,
      checklist: asJson(checklist),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'session_id' }
  )
  if (error) throw new Error(error.message)
  return checklist
}

async function readRepoText(slug: string, branch: string): Promise<string | null> {
  try {
    return (await readFile(slug, MEASUREMENT_PATH, branch)).content
  } catch (err) {
    if (err instanceof FileNotFoundError) return null
    throw err
  }
}

// Where the site stands relative to the saved settings.
export async function measurementRepoState(m: LoadedMeasurement): Promise<RepoSyncState> {
  if (!m.githubRepo) return 'no-repo'
  if (!m.exists || !m.settings.indexNowKey) return 'out-of-sync'
  try {
    const want = buildRepoMeasurementFile(m.settings)
    const [draft, main] = await Promise.all([
      readRepoText(m.githubRepo, DRAFT_BRANCH),
      readRepoText(m.githubRepo, MAIN_BRANCH),
    ])
    if (main === want) return 'in-sync'
    if (draft === want) return 'pending-publish'
    return 'out-of-sync'
  } catch (err) {
    console.warn('[measurement] repo state read failed:', err)
    return 'unknown'
  }
}

// Write content/measurement.json to the draft branch ("Publish to live" ships
// it). Skips the commit when the draft already has these exact bytes.
export async function pushMeasurementToRepo(args: {
  githubRepo: string
  settings: MeasurementSettings
  actor: { name?: string | null; email?: string | null }
}): Promise<void> {
  const { githubRepo, settings, actor } = args
  const content = buildRepoMeasurementFile(settings)
  await ensureDraftBranch(githubRepo)
  let sha: string | undefined
  try {
    const existing = await readFile(githubRepo, MEASUREMENT_PATH, DRAFT_BRANCH)
    if (existing.content === content) return
    sha = existing.sha
  } catch (err) {
    if (!(err instanceof FileNotFoundError)) throw err
  }
  await writeFile(githubRepo, MEASUREMENT_PATH, content, DRAFT_BRANCH, 'chore: update measurement settings', {
    ...(sha ? { expectedSha: sha } : {}),
    authorName: actor.name ?? 'Revaltus Admin',
    authorEmail: actor.email ?? 'admin@revaltus.com',
  })
}

// Discovery (lib/site-data/check.ts) found the GSC property / GA4 property id:
// record them, but never overwrite what an operator typed. DB-only fields, so
// nothing is pushed to the repo.
export async function fillEmptyMeasurementFields(
  sessionId: string,
  fills: { gscProperty?: string; ga4PropertyId?: string }
): Promise<void> {
  const current = await loadMeasurement(sessionId)
  const next: MeasurementSettings = { ...current.settings }
  let changed = false
  if (fills.gscProperty && !next.gscProperty) {
    next.gscProperty = fills.gscProperty
    changed = true
  }
  if (fills.ga4PropertyId && !next.ga4PropertyId) {
    next.ga4PropertyId = fills.ga4PropertyId
    changed = true
  }
  if (!changed) return
  if (!next.indexNowKey) next.indexNowKey = newIndexNowKey()
  const { error } = await createServerClient()
    .from('site_measurement_settings')
    .upsert(
      { session_id: sessionId, settings: asJson(next), updated_at: new Date().toISOString() },
      { onConflict: 'session_id' }
    )
  if (error) throw new Error(error.message)
}
