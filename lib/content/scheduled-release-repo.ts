// GitHub side of the daily scheduled-post release: when a post's day arrives,
// stamp it in main's content/lastmod.json. That commit triggers the Vercel
// build, and the template hides posts dated after today at build time.
import {
  MAIN_BRANCH,
  FileNotFoundError,
  listTree,
  readFile,
  readTextBlobs,
  syncMainIntoDraft,
  writeFile,
} from '@/lib/github/repo-files'
import { splitFile } from '@/lib/editor/frontmatter'
import { todayInSiteTz } from '@/lib/content/post-dates'
import { LASTMOD_PATH, parseLastmodFile, serializeLastmodFile } from '@/lib/content/lastmod-manifest'
import { pingIndexNowForChanges } from '@/lib/content/lastmod-repo'
import { findDuePosts } from '@/lib/content/scheduled-release'

const POSTS_PREFIX = 'content/posts/'

function unquote(v: string): string {
  const t = v.trim()
  return t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0] ? t.slice(1, -1).trim() : t
}

export async function releaseDuePosts(
  githubRepo: string,
  liveSiteUrl: string | null,
  now: Date
): Promise<{ released: string[] }> {
  const tree = await listTree(githubRepo, MAIN_BRANCH, POSTS_PREFIX)
  const entries = tree.filter((e) => e.type === 'blob' && e.path.startsWith(POSTS_PREFIX) && e.path.endsWith('.md'))
  const posts = (await readTextBlobs(githubRepo, entries)).map((f) => ({
    path: f.path,
    date: unquote(splitFile(f.content).frontmatter?.fields['date'] ?? ''),
  }))

  let lastmodText: string | null = null
  let expectedSha: string | undefined
  try {
    const blob = await readFile(githubRepo, LASTMOD_PATH, MAIN_BRANCH)
    lastmodText = blob.content
    expectedSha = blob.sha
  } catch (err) {
    if (!(err instanceof FileNotFoundError)) throw err
  }
  const lastmod = parseLastmodFile(lastmodText)

  const due = findDuePosts(posts, lastmod, todayInSiteTz(now))
  if (due.length === 0) return { released: [] }

  const iso = now.toISOString()
  const files = { ...lastmod.files }
  for (const p of due) files[p] = iso
  await writeFile(
    githubRepo,
    LASTMOD_PATH,
    serializeLastmodFile({ version: 1, files }),
    MAIN_BRANCH,
    'chore: release scheduled posts',
    expectedSha ? { expectedSha } : {}
  )

  // Main is what builds the site, so a failed draft sync never undoes the release.
  try {
    const sync = await syncMainIntoDraft(githubRepo)
    if (!sync.synced) console.warn(`[release-scheduled-posts] draft sync skipped for ${githubRepo}: ${sync.reason}`)
  } catch (err) {
    console.warn(`[release-scheduled-posts] draft sync failed for ${githubRepo}:`, err instanceof Error ? err.message : err)
  }

  try {
    await pingIndexNowForChanges({
      slug: githubRepo,
      liveSiteUrl,
      changes: due.map((path) => ({ path, status: 'modified' })),
    })
  } catch (err) {
    console.warn(`[release-scheduled-posts] IndexNow ping failed for ${githubRepo}:`, err instanceof Error ? err.message : err)
  }
  return { released: due }
}
