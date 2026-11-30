// GitHub side of content/lastmod.json (see lastmod-manifest.ts) plus the
// IndexNow ping that follows a publish.
import {
  DRAFT_BRANCH,
  MAIN_BRANCH,
  FileNotFoundError,
  getDraftChangedPaths,
  readFile,
  writeFile,
} from '@/lib/github/repo-files'
import { resolveBlogConfig } from '@/lib/content/blog-config'
import { isLiveHost } from '@/lib/visibility/live-host'
import {
  LASTMOD_PATH,
  applyChangesToLastmod,
  contentPathToUrlPath,
  parseLastmodFile,
  serializeLastmodFile,
  type ChangedPath,
} from './lastmod-manifest'
import { MEASUREMENT_PATH, parseRepoMeasurementFile } from './measurement-file'

async function readOptional(slug: string, path: string, branch: string): Promise<{ content: string; sha: string } | null> {
  try {
    const blob = await readFile(slug, path, branch)
    return { content: blob.content, sha: blob.sha }
  } catch (err) {
    if (err instanceof FileNotFoundError) return null
    throw err
  }
}

// Stamp the pages/posts the draft changed into the DRAFT's lastmod.json, so the
// publish merge carries it. Returns the changed paths (for the IndexNow ping).
export async function stampLastmodOnDraft(slug: string, now: Date): Promise<ChangedPath[]> {
  const changes = await getDraftChangedPaths(slug)
  const current = await readOptional(slug, LASTMOD_PATH, DRAFT_BRANCH)
  const next = applyChangesToLastmod(parseLastmodFile(current?.content ?? null), changes, now)
  if (next) {
    await writeFile(slug, LASTMOD_PATH, serializeLastmodFile(next), DRAFT_BRANCH, 'chore: record page modified dates', {
      ...(current ? { expectedSha: current.sha } : {}),
    })
  }
  return changes
}

const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow'

// Tell Bing/Yandex/Seznam/Naver which URLs just changed. Live domains only (a
// staging *.vercel.app ping is pointless), needs the site's IndexNow key from
// main's measurement.json. Non-fatal by design: callers run it in after().
export async function pingIndexNowForChanges(args: {
  slug: string
  liveSiteUrl: string | null
  changes: ChangedPath[]
}): Promise<{ pinged: number; skipped?: string }> {
  const { slug, liveSiteUrl, changes } = args
  if (!liveSiteUrl || !isLiveHost(liveSiteUrl)) return { pinged: 0, skipped: 'not a live domain' }
  const measurement = await readOptional(slug, MEASUREMENT_PATH, MAIN_BRANCH)
  const key = measurement ? parseRepoMeasurementFile(measurement.content)?.indexNowKey : undefined
  if (!key) return { pinged: 0, skipped: 'no IndexNow key' }

  // The engines verify ownership by fetching the key file. On the publish that
  // first ships measurement.json the deploy isn't live yet, so check first and
  // skip rather than send a ping that fails verification.
  const origin = new URL(liveSiteUrl).origin
  const keyLive = await fetch(`${origin}/indexnow-key.txt`, { signal: AbortSignal.timeout(10_000) })
    .then(async (r) => r.ok && (await r.text()).trim() === key)
    .catch(() => false)
  if (!keyLive) return { pinged: 0, skipped: 'key file not live yet' }

  const blogFile = await readOptional(slug, 'content/blog.json', MAIN_BRANCH)
  let blogRaw: unknown = null
  try {
    blogRaw = blogFile ? JSON.parse(blogFile.content) : null
  } catch {
    blogRaw = null
  }
  const blogPath = resolveBlogConfig(blogRaw).path
  const urlList = [
    ...new Set(
      changes
        .filter((c) => c.status !== 'removed')
        .map((c) => contentPathToUrlPath(c.path, blogPath))
        .filter((p): p is string => p !== null)
        .map((p) => `${origin}${p}`)
    ),
  ].slice(0, 10000)
  if (urlList.length === 0) return { pinged: 0, skipped: 'no page changes' }

  const res = await fetch(INDEXNOW_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host: new URL(origin).hostname,
      key,
      keyLocation: `${origin}/indexnow-key.txt`,
      urlList,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok && res.status !== 202) throw new Error(`IndexNow responded ${res.status}`)
  return { pinged: urlList.length }
}
