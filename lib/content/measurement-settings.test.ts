import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MeasurementSettingsSchema, buildRepoMeasurementFile, type MeasurementSettings } from './measurement-file'

const h = vi.hoisted(() => ({
  files: {} as Record<string, { content: string; sha: string }>,
  writes: [] as Array<{ branch: string; content: string; opts: Record<string, unknown> }>,
}))

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }))
vi.mock('@/lib/github/repo-files', () => {
  class FileNotFoundError extends Error {}
  return {
    DRAFT_BRANCH: 'draft',
    MAIN_BRANCH: 'main',
    FileNotFoundError,
    ensureDraftBranch: async () => undefined,
    readFile: async (_slug: string, path: string, branch: string) => {
      const f = h.files[`${branch}:${path}`]
      if (!f) throw new FileNotFoundError(path)
      return { path, ...f }
    },
    writeFile: async (_s: string, _p: string, content: string, branch: string, _m: string, opts: Record<string, unknown>) => {
      h.writes.push({ branch, content, opts })
      return { commitSha: 'c', blobSha: 'b' }
    },
  }
})

import { measurementRepoState, pushMeasurementToRepo, type LoadedMeasurement } from './measurement-settings'

const settings: MeasurementSettings = {
  ...MeasurementSettingsSchema.parse({ ga4MeasurementId: 'G-ABC1234' }),
  indexNowKey: '0123456789abcdef0123456789abcdef',
}
const loaded = (over: Partial<LoadedMeasurement> = {}): LoadedMeasurement => ({
  settings,
  checklist: {},
  exists: true,
  githubRepo: 'Revaltus/x',
  published: true,
  ...over,
})
const file = buildRepoMeasurementFile(settings)

beforeEach(() => {
  h.files = {}
  h.writes = []
})

describe('measurementRepoState', () => {
  it('reports where the saved settings are', async () => {
    expect(await measurementRepoState(loaded({ githubRepo: null }))).toBe('no-repo')
    expect(await measurementRepoState(loaded())).toBe('out-of-sync')
    h.files['draft:content/measurement.json'] = { content: file, sha: 'd' }
    expect(await measurementRepoState(loaded())).toBe('pending-publish')
    h.files['main:content/measurement.json'] = { content: file, sha: 'm' }
    expect(await measurementRepoState(loaded())).toBe('in-sync')
  })
})

describe('pushMeasurementToRepo', () => {
  it('creates the file on the draft, then updates with the sha, and skips identical bytes', async () => {
    await pushMeasurementToRepo({ githubRepo: 'Revaltus/x', settings, actor: { name: 'A', email: 'a@x.com' } })
    expect(h.writes[0]).toMatchObject({ branch: 'draft', content: file, opts: { authorName: 'A', authorEmail: 'a@x.com' } })

    h.files['draft:content/measurement.json'] = { content: '{"version":1}\n', sha: 'old' }
    await pushMeasurementToRepo({ githubRepo: 'Revaltus/x', settings, actor: {} })
    expect(h.writes[1].opts).toMatchObject({ expectedSha: 'old' })

    h.files['draft:content/measurement.json'] = { content: file, sha: 'same' }
    await pushMeasurementToRepo({ githubRepo: 'Revaltus/x', settings, actor: {} })
    expect(h.writes).toHaveLength(2)
  })
})
