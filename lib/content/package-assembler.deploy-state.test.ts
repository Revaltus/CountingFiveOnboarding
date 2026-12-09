import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  tree: [] as Array<{ path: string; sha: string; type: 'blob' | 'tree' }>,
  treeError: null as unknown,
  ensureError: null as unknown,
  lastDeploy: null as string | null,
  lastDeployCalls: 0,
}))

vi.mock('@/lib/github/repo-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/github/repo-files')>()),
  ensureDraftBranch: async () => {
    if (h.ensureError) throw h.ensureError
  },
  listTree: async () => {
    if (h.treeError) throw h.treeError
    return h.tree
  },
  findLastDeployCommitSha: async () => {
    h.lastDeployCalls++
    return h.lastDeploy
  },
  readBlobBySha: async () => null,
}))

import { hasDeployedPackage, isUnbuiltRepoError, previewRedeploy } from './package-assembler'
import { DEPLOY_MANIFEST_PATH } from '@/lib/github/deploy-commit'

function httpError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

const blob = (path: string) => ({ path, sha: `sha-${path}`, type: 'blob' as const })

beforeEach(() => {
  h.tree = []
  h.treeError = null
  h.ensureError = null
  h.lastDeploy = null
  h.lastDeployCalls = 0
})

describe('isUnbuiltRepoError', () => {
  it('treats a missing repo/ref (404) and an empty repo (409) as unbuilt', () => {
    expect(isUnbuiltRepoError(httpError(404, 'Not Found'))).toBe(true)
    expect(isUnbuiltRepoError(httpError(409, 'Git Repository is empty.'))).toBe(true)
  })

  it('does not swallow other failures', () => {
    expect(isUnbuiltRepoError(httpError(409, 'Update is not a fast forward'))).toBe(false)
    expect(isUnbuiltRepoError(httpError(500, 'Server Error'))).toBe(false)
    expect(isUnbuiltRepoError(new Error('network'))).toBe(false)
    expect(isUnbuiltRepoError(null)).toBe(false)
  })
})

describe('hasDeployedPackage', () => {
  it('is true when the deploy manifest is on draft', async () => {
    h.tree = [blob('content/pages/home.md'), blob(DEPLOY_MANIFEST_PATH)]
    expect(await hasDeployedPackage('o/r')).toBe(true)
    expect(h.lastDeployCalls).toBe(0)
  })

  it('is false for a template-seeded repo without a package, without listing commits', async () => {
    h.tree = [blob('content/pages/home.md'), blob('content/brand.json'), blob('content/nav.json')]
    expect(await hasDeployedPackage('o/r')).toBe(false)
    expect(h.lastDeployCalls).toBe(0)
  })

  it('falls back to the deploy commit for pre-manifest sites', async () => {
    h.tree = [blob('content/brand.md')]
    h.lastDeploy = 'abc'
    expect(await hasDeployedPackage('o/r')).toBe(true)
    h.lastDeploy = null
    expect(await hasDeployedPackage('o/r')).toBe(false)
  })

  it('is false for an empty or missing repo', async () => {
    h.treeError = httpError(409, 'Git Repository is empty.')
    expect(await hasDeployedPackage('o/r')).toBe(false)
    h.treeError = httpError(404, 'Not Found')
    expect(await hasDeployedPackage('o/r')).toBe(false)
  })

  it('rethrows unrelated GitHub failures', async () => {
    h.treeError = httpError(502, 'Bad Gateway')
    await expect(hasDeployedPackage('o/r')).rejects.toThrow('Bad Gateway')
  })
})

describe('previewRedeploy on a new repo', () => {
  it('reports not-deployed instead of throwing for an empty repo', async () => {
    h.ensureError = httpError(409, 'Git Repository is empty.')
    expect(await previewRedeploy('o/r')).toEqual({ previouslyDeployed: false, preserved: [] })
  })

  it('reports not-deployed for a repo GitHub cannot find', async () => {
    h.ensureError = httpError(404, 'Not Found')
    expect(await previewRedeploy('o/r')).toEqual({ previouslyDeployed: false, preserved: [] })
  })

  it('still surfaces other errors', async () => {
    h.ensureError = httpError(500, 'Server Error')
    await expect(previewRedeploy('o/r')).rejects.toThrow('Server Error')
  })
})
